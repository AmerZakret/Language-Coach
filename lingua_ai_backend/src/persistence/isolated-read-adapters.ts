// Inactive synthetic composition. No request can supply SQL, a callback or Tx.
import { JwtService } from '@nestjs/jwt';
import { inactiveJwtScope } from './inactive-runtime-contract';
import { ExtractJwt } from 'passport-jwt';
import { UnauthorizedException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { ApplicationPgError } from './pg-errors';
import { IDENTITY_V4 } from './pg-config';
import { dataProperties } from './domain-row-mapping';
import { isolatedReadRepositoryScope } from './repository-scope';
import type { CoordinationProfile } from './resume-migrations';
import type { FoundationTx } from './application-transaction';
import { PgUsersRepository } from './users.repository';
import { PgLessonsRepository } from './lessons.repository';
import { PgProgressesRepository } from './progress.repositories';
import { PgCommunityRepository } from './community.repositories';
import { SyntheticCommunityMedia } from './community-media';
import { PgFlashcardsRepository } from './flashcards.repositories';
import { PgChatRepository } from './chat.repositories';
import { targetLanguageCode } from '../common/target-language';
import { withVerifiedReadSnapshot } from './read-snapshot-broker';

export function createIsolatedReadAdapters(
  database: ApplicationDatabase,
  authority: IsolatedAuthority,
  key: string,
  input: {
    confirmation: 'synthetic-m4h-tests';
    dataTimelineId: string;
    generation: string;
  },
  profile: CoordinationProfile = 'm4b',
  metadata?: ApplicationDatabase,
) {
  dataProperties(input, ['confirmation', 'dataTimelineId', 'generation']);
  const pin = Object.freeze({ ...input });
  if (
    pin.confirmation !== 'synthetic-m4h-tests' ||
    typeof pin.dataTimelineId !== 'string' ||
    !IDENTITY_V4.test(pin.dataTimelineId) ||
    typeof pin.generation !== 'string' ||
    !/^[1-9][0-9]{0,15}$/.test(pin.generation) ||
    BigInt(pin.generation) > 9007199254740990n ||
    typeof key !== 'string' ||
    Buffer.byteLength(key) < 48 ||
    Buffer.byteLength(key) > 256 ||
    !isIsolatedAuthority(authority)
  )
    throw new ApplicationPgError('DISABLED');
  const { scope, transactions: t } = isolatedReadRepositoryScope(
    database,
    profile,
    'synthetic-m6c-read-only',
  );
  const users = new PgUsersRepository(scope),
    lessons = new PgLessonsRepository(scope),
    progress = new PgProgressesRepository(scope);
  const unsupported = (): never => {
    throw new ApplicationPgError('DISABLED');
  };
  const cards = new PgFlashcardsRepository(scope, {
    generateContext: unsupported,
  });
  const chat = new PgChatRepository(scope, { generateReply: unsupported });
  const community = new PgCommunityRepository(
    scope,
    new SyntheticCommunityMedia(),
    () => new Date(),
  );
  const jwt = new JwtService({ secret: key }),
    extract = ExtractJwt.fromAuthHeaderAsBearerToken();
  const unauthorized = (): never => {
    throw new UnauthorizedException('User not found or session invalid');
  };
  type Snapshot = Awaited<ReturnType<IsolatedAuthority['snapshot']>>;
  function check(s: Snapshot) {
    if (
      s.mode !== 'OPEN' ||
      s.pending_intent_count !== '0' ||
      s.orphan_effect_count !== '0' ||
      s.timeline_id !== pin.dataTimelineId ||
      s.generation !== pin.generation ||
      s.application_storage_identity !==
        database.config.identity?.storageIdentity ||
      s.application_database_instance_id !==
        database.config.identity?.databaseInstanceId
    )
      throw new ApplicationPgError('DISABLED');
  }
  async function run<T>(
    owner: string | undefined,
    work: (tx: FoundationTx) => Promise<T>,
  ) {
    const before = await authority.snapshot();
    check(before);
    const missing = Symbol('missing-user');
    if (!metadata) throw new ApplicationPgError('DISABLED');
    const result = await withVerifiedReadSnapshot(
      metadata,
      database,
      before,
      profile,
      (snapshotId, deadline) =>
        t.run(
          async (tx) => {
            if (owner !== undefined && !(await users.findById(tx, owner)))
              return missing;
            return work(tx);
          },
          {
            isolation: 'REPEATABLE READ',
            readOnly: true,
            snapshotId,
            timeoutMs: Math.max(1, deadline - Date.now()),
          },
        ),
    );
    const after = await authority.snapshot();
    check(after);
    if (!isDeepStrictEqual(before, after))
      throw new ApplicationPgError('DISABLED');
    if (result === missing) return unauthorized();
    return result;
  }
  async function subject(bearer: string) {
    try {
      if (typeof bearer !== 'string' || bearer.length > 8192)
        return unauthorized();
      const token = extract({ headers: { authorization: bearer } });
      if (!token) return unauthorized();
      const p = await jwt.verifyAsync<{ sub: unknown }>(token, {
        algorithms: ['HS256'],
        ignoreExpiration: false,
        ...(profile === 'wp1-runtime' || profile === 'wp2-runtime'
          ? inactiveJwtScope(database.config.identity!)
          : {}),
      });
      if (typeof p.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(p.sub))
        return unauthorized();
      return p.sub.toLowerCase();
    } catch {
      return unauthorized();
    }
  }
  const language = (raw?: string) =>
    raw === undefined ? undefined : targetLanguageCode(raw);
  return Object.freeze({
    lessons: (raw?: string, level?: string) => {
      const code = language(raw);
      return run(undefined, (tx) => lessons.findAll(tx, code, level));
    },
    lesson: (id: string) => run(undefined, (tx) => lessons.findOne(tx, id)),
    progress: async (bearer: string, raw?: string) => {
      const code = language(raw),
        owner = await subject(bearer);
      return run(owner, (tx) => progress.snapshot(tx, owner, code));
    },
    feed: async (bearer: string, page = 1, limit = 10, raw?: string) => {
      const code = language(raw),
        owner = await subject(bearer);
      return run(owner, (tx) => community.feed(tx, owner, page, limit, code));
    },
    cards: async (bearer: string, due: boolean, raw?: string) => {
      const code = language(raw),
        owner = await subject(bearer);
      return run(owner, (tx) =>
        due ? cards.getDue(tx, owner, code) : cards.getAll(tx, owner, code),
      );
    },
    history: async (bearer: string, raw?: string) => {
      const code = language(raw),
        owner = await subject(bearer);
      return run(owner, (tx) => chat.getHistory(tx, owner, code));
    },
    // Only the inactive AuthService adapter may expose this to a login request.
    loginUser: (email: string) =>
      run(undefined, (tx) => users.findByEmail(tx, email)),
    assertCurrent: () => run(undefined, () => Promise.resolve()),
  });
}
