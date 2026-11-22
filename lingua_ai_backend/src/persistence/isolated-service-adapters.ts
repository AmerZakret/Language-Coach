import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { inactiveJwtScope } from './inactive-runtime-contract';
import { ExtractJwt } from 'passport-jwt';
import type { Request } from 'express';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import {
  isolatedWriteRepositoryScope,
  repositoryQuery,
} from './repository-scope';
import {
  PgFlashcardsRepository,
  type FlashcardMutation,
} from './flashcards.repositories';
import { PgChatRepository, type ChatSendInput } from './chat.repositories';
import { dataProperties } from './domain-row-mapping';
import {
  mutationOperationId,
  mutationFailure,
} from './mutation-receipts.repository';
import type { IsolatedWriteTx } from './isolated-write-transaction';
import type { CoordinationProfile } from './resume-migrations';
import { serializePgUser, type ProfilePatch } from './users.repository';
import type { CompletionInput } from './progress.repositories';
import type { TextCommunityMutation } from './isolated-domain-repositories';
import { IsolatedMediaRecovery } from './isolated-media-recovery';
import type { SyntheticVersionObservation } from './media-recovery-contract';
import { sha256 } from './pg-schema';
import { isDeepStrictEqual } from 'node:util';
import { IDENTITY_V4 } from './pg-config';
import {
  isSyntheticInference,
  type SyntheticInference,
} from './synthetic-inference.test-support';

/** Test composition only. No Nest registration, routing, env flag or real AI.
 * JWT signing belongs to the test harness; this factory only verifies tokens.
 * Each command re-verifies the token and re-admits against independent authority.
 * No owner, generation, raw transaction or external callback is accepted by a command.
 */
export function createIsolatedServiceAdapters(
  database: ApplicationDatabase,
  authority: IsolatedAuthority,
  verificationKey: string,
  configuration?: {
    confirmation: 'synthetic-m4h-tests';
    dataTimelineId: string;
    generation: string;
  },
  profile: CoordinationProfile = 'm4b',
  inference?: SyntheticInference,
) {
  if (
    ((profile === 'wp1-runtime' || profile === 'wp2-runtime') &&
      inference !== undefined) ||
    (inference !== undefined && !isSyntheticInference(inference))
  )
    throw new ApplicationPgError('DISABLED');
  dataProperties(configuration, [
    'confirmation',
    'dataTimelineId',
    'generation',
  ]);
  const expected = Object.freeze({ ...configuration! });
  if (
    expected.confirmation !== 'synthetic-m4h-tests' ||
    typeof expected.dataTimelineId !== 'string' ||
    !IDENTITY_V4.test(expected.dataTimelineId) ||
    typeof expected.generation !== 'string' ||
    !/^[1-9][0-9]{0,15}$/.test(expected.generation) ||
    BigInt(expected.generation) > 9007199254740990n ||
    typeof verificationKey !== 'string' ||
    Buffer.byteLength(verificationKey) < 48 ||
    Buffer.byteLength(verificationKey) > 256
  )
    throw new ApplicationPgError('DISABLED');
  const r = createIsolatedWriteRepositories(
    database,
    authority,
    'synthetic-m4b-tests',
    profile,
  );
  const t = r.transactions;
  const scope = isolatedWriteRepositoryScope(t, 'synthetic-m4b-tests');
  const jwt = new JwtService({
    secret: verificationKey,
    verifyOptions: { algorithms: ['HS256'] },
  });
  const extract = ExtractJwt.fromAuthHeaderAsBearerToken();
  const unauthorized = (): never => {
    throw new UnauthorizedException('User not found or session invalid');
  };
  const disabled = (): never => {
    throw new ApplicationPgError('DISABLED');
  };
  let contextCalls = 0,
    replyCalls = 0;

  // Pure bounded synthetic results. No injected provider, sockets, timers, remote
  // I/O or ambiguous external execution. Real provider preparation is deferred.
  const cards = new PgFlashcardsRepository(scope, {
    generateContext: (word, translation, language) => {
      if (profile === 'wp1-runtime' || profile === 'wp2-runtime')
        return disabled();
      contextCalls++;
      if (inference)
        return inference.generateContext(word, translation, language);
      return Promise.resolve({
        sentences: [`Synthetic ${language}: ${word} / ${translation}`],
        mnemonic: 'Synthetic fixture',
      });
    },
  });
  const chat = new PgChatRepository(scope, {
    generateReply: (message) => {
      if (profile === 'wp1-runtime' || profile === 'wp2-runtime')
        return disabled();
      replyCalls++;
      if (inference) return inference.generateReply(message);
      return Promise.resolve({
        reply: `Synthetic: ${message}`,
        correction: '',
      });
    },
  });
  async function execute<T>(
    bearer: string,
    work: (tx: IsolatedWriteTx) => Promise<T>,
  ) {
    if (typeof bearer !== 'string' || bearer.length > 8192)
      return unauthorized();
    const token = extract({ headers: { authorization: bearer } } as Request);
    if (!token) return unauthorized();
    let owner: string;
    try {
      const payload = await jwt.verifyAsync<Record<string, unknown>>(token, {
        algorithms: ['HS256'],
        ignoreExpiration: false,
        ...(profile === 'wp1-runtime' || profile === 'wp2-runtime'
          ? inactiveJwtScope(database.config.identity!)
          : {}),
      });
      if (
        !payload ||
        typeof payload.sub !== 'string' ||
        !/^[0-9a-f]{24}$/i.test(payload.sub)
      )
        return unauthorized();
      // Match existing ObjectId parameter semantics, never an HTTP owner field.
      owner = payload.sub.toLowerCase();
    } catch {
      return unauthorized();
    }
    const admission = await t.admit(owner);
    const absent = Symbol('missing-authenticated-user');
    const result = await t.run(admission, async (tx) => {
      const observed = await authority.snapshot();
      if (
        t.timeline(tx) !== expected.dataTimelineId ||
        observed.generation !== expected.generation
      )
        return disabled();
      // Same principal lookup as JwtStrategy.validate, on this fenced client.
      // Constructing PassportStrategy here would overwrite the global strategy
      // with a request-scoped transaction that expires at the end of this call.
      if (!(await r.me(tx))) return absent;
      return work(tx);
    });
    // Preserve 401 outside the transaction manager's sanitized persistence errors.
    if (result === absent) return unauthorized();
    return result;
  }
  const keyed = (tx: IsolatedWriteTx, key: string) => ({
    operationId: mutationOperationId(key),
    dataTimelineId: t.timeline(tx),
    legacyReceipts: false,
  });
  const capture = <T extends object>(value: T, keys: readonly string[]): T => {
    dataProperties(value, keys);
    return Object.freeze({ ...value });
  };
  const binding = (
    s: Awaited<ReturnType<IsolatedAuthority['checkpointObservation']>>,
  ) => ({
    database: s.authorityDatabase,
    environment: s.environment,
    storage: s.storage_identity,
    applicationStorage: s.application_storage_identity,
    applicationInstance: s.application_database_instance_id,
    timeline: s.timeline_id,
    generation: s.generation,
    revision: s.revision,
    mode: s.mode,
    event: s.last_event,
    adoption: s.resume_admission,
  });
  return Object.freeze({
    me: (bearer: string) =>
      execute(bearer, async (tx) => serializePgUser((await r.me(tx))!)),
    updateProfile: async (bearer: string, patch: ProfilePatch) => {
      const captured = capture(patch, ['name', 'targetLanguage']);
      return execute(bearer, async (tx) => {
        const user = await r.profile(tx, captured);
        if (!user) return unauthorized();
        return serializePgUser(user);
      });
    },
    completeLesson: async (bearer: string, input: CompletionInput) => {
      const captured = capture(input, ['lessonId', 'score', 'progressEpoch']);
      return execute(bearer, (tx) => r.complete(tx, captured));
    },
    resetProgress: (bearer: string, expectedEpoch: number, key: string) =>
      execute(bearer, (tx) => r.reset(tx, expectedEpoch, key)),
    getResetReceipt: (bearer: string, expectedEpoch: number, key: string) =>
      execute(bearer, (tx) => r.recoverReset(tx, expectedEpoch, key)),
    flashcard: async (
      bearer: string,
      command: FlashcardMutation,
      key: string,
    ) => {
      let captured = capture(command, ['type', 'id', 'input', 'score']);
      if ('input' in captured)
        captured = Object.freeze({
          ...captured,
          input: capture(captured.input, [
            'targetWord',
            'turkishTranslation',
            'targetLanguage',
            'nativeLanguage',
            'nativeTranslation',
            'exampleSentence',
            'note',
          ]),
        }) as FlashcardMutation;
      return execute(bearer, (tx) =>
        t.operation(tx, () =>
          cards.mutate(tx, t.owner(tx), captured, keyed(tx, key)),
        ),
      );
    },
    sendMessage: async (bearer: string, input: ChatSendInput, key: string) => {
      const captured = capture(input, [
        'message',
        'language',
        'targetLanguage',
      ]);
      return execute(bearer, (tx) =>
        t.operation(tx, () =>
          chat.send(tx, t.owner(tx), captured, keyed(tx, key)),
        ),
      );
    },
    clearHistory: (bearer: string, language: string | undefined, key: string) =>
      execute(bearer, (tx) => r.clearChat(tx, language, key)),
    community: async (
      bearer: string,
      input: TextCommunityMutation,
      key: string,
    ) => {
      const captured = capture(input, [
        'type',
        'learningLanguage',
        'text',
        'id',
        'expectedRevision',
        'liked',
      ]);
      return execute(bearer, async (tx) => {
        if (profile === 'wp2-runtime' && captured.type === 'community-create') {
          const pending = await repositoryQuery(
            scope,
            tx,
            "SELECT 1 FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind='upload' AND operation_id=$2",
            [t.owner(tx), mutationOperationId(key)],
          );
          if (pending.rowCount)
            return mutationFailure('IDEMPOTENCY_CONFLICT', 409);
        }
        return r.community(tx, captured, key);
      });
    },
    /** Read-only owner authorization, then independent journal/reference observation.
     * No app transaction is held while acquiring the observer's app connection.
     * A second admission rejects CLOSE/generation changes; no result grants effects.
     */
    inspectMedia: async (
      bearer: string,
      id: string,
      observation: SyntheticVersionObservation,
      mediaAuthority: IsolatedAuthority,
    ) => {
      // An operator connection is required for the existing C2 read-only journal API.
      // It must describe the same authority, never a caller-substituted store.
      dataProperties(observation, [
        'scope',
        'objectId',
        'storageIdentity',
        'key',
        'version',
        'sha256',
        'bytes',
        'contentType',
        'state',
      ]);
      const captured = Object.freeze({ ...observation });
      const owner = await execute(bearer, (tx) => Promise.resolve(t.owner(tx)));
      if (!isIsolatedAuthority(mediaAuthority)) return disabled();
      const before = await authority.snapshot();
      if (
        !isDeepStrictEqual(
          binding(await authority.checkpointObservation()),
          binding(await mediaAuthority.checkpointObservation()),
        )
      )
        return disabled();
      const ledger = await mediaAuthority.mediaEvidence(id);
      if (!ledger || ledger.owner_hash !== sha256(owner)) return unauthorized();
      const result = await new IsolatedMediaRecovery(
        mediaAuthority,
        database,
        'synthetic-m4g-media-tests',
        profile,
      ).inspect(id, captured);
      await execute(bearer, async () => {
        if (!isDeepStrictEqual(before, await authority.snapshot()))
          return disabled();
      });
      return result;
    },
    providerEvidence: () =>
      Object.freeze({
        scope:
          profile === 'wp1-runtime' || profile === 'wp2-runtime'
            ? 'UNAVAILABLE'
            : 'SIMULATED_ONLY',
        contextCalls,
        replyCalls,
      }),
    register: disabled,
    guest: disabled,
    uploadMedia: disabled,
    deleteMedia: disabled,
    install: disabled,
  });
}
