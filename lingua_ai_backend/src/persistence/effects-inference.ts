// Explicit isolated WP2 text effects. Never imported by the normal AppModule.
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { GeminiTextProvider } from '../operations/gemini-text-provider';
import { AbuseControls } from '../security/abuse-controls';
import { ProviderBudget } from '../security/provider-budget';
import { EffectJournal, type EffectOperation } from './effect-journal';
import { ApplicationPgError } from './pg-errors';
import { repositoryQuery } from './repository-scope';
import { dataProperties } from './domain-row-mapping';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import { tryTargetLanguage } from '../common/target-language';
import { PgChatRepository, type ChatSendInput } from './chat.repositories';
import {
  PgFlashcardsRepository,
  snapshotFlashcardInput,
  type FlashcardMutation,
} from './flashcards.repositories';
import { flashcardRow } from './flashcard-mapping';
import {
  mutationOperationId,
  mutationRequestHash,
  mutationFailure,
} from './mutation-receipts.repository';
import type { IsolatedWriteTx } from './isolated-write-transaction';
import { PgUsersRepository } from './users.repository';

export interface GeminiEffectConfiguration {
  provider: 'gemini';
  model: 'gemini-3.1-flash-lite';
  apiKey: string;
  timeoutMs: number;
  maxOutputTokens: number;
}
const instances = new WeakSet<EffectsInference>();
export const isEffectsInference = (value: EffectsInference) =>
  instances.has(value) &&
  Object.getPrototypeOf(value) === EffectsInference.prototype;
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export class EffectsInference {
  private readonly provider: GeminiTextProvider;
  private readonly config: Readonly<GeminiEffectConfiguration>;
  private readonly controls: AbuseControls;
  private readonly budget: ProviderBudget;
  private closed = false;
  constructor(
    readonly journal: EffectJournal,
    configuration: GeminiEffectConfiguration,
    confirmation: 'isolated-wp2-only',
  ) {
    dataProperties(configuration, [
      'provider',
      'model',
      'apiKey',
      'timeoutMs',
      'maxOutputTokens',
    ]);
    const c = Object.freeze({ ...configuration });
    if (
      confirmation !== 'isolated-wp2-only' ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      process.env.NODE_ENV === 'production' ||
      Object.getPrototypeOf(journal) !== EffectJournal.prototype ||
      c.provider !== 'gemini' ||
      c.model !== 'gemini-3.1-flash-lite' ||
      typeof c.apiKey !== 'string' ||
      !c.apiKey.trim() ||
      c.apiKey.length > 512 ||
      /[\r\n]/.test(c.apiKey) ||
      !Number.isInteger(c.timeoutMs) ||
      c.timeoutMs < 500 ||
      c.timeoutMs > 20000 ||
      !Number.isInteger(c.maxOutputTokens) ||
      c.maxOutputTokens < 64 ||
      c.maxOutputTokens > 512
    ) {
      throw new ApplicationPgError('CONFIGURATION');
    }
    this.config = c;
    this.controls = new AbuseControls();
    this.budget = new ProviderBudget(this.controls);
    const values = {
      AI_ENABLED: true,
      GEMINI_API_KEY: c.apiKey,
      GEMINI_MODEL: c.model,
      GEMINI_VALIDATION_OUTPUT_LIMIT: c.maxOutputTokens,
      PROVIDER_MAX_RETRIES: 0,
      PROVIDER_CHAT_TIMEOUT_MS: c.timeoutMs,
      PROVIDER_WRITING_TIMEOUT_MS: c.timeoutMs,
      PROVIDER_FLASHCARD_TIMEOUT_MS: c.timeoutMs,
    };
    // ConfigService's process.env fallback is disabled for this explicit port.
    const config = new ConfigService(values);
    (config as unknown as { skipProcessEnv: boolean }).skipProcessEnv = true;
    // This executor owns the budget around the whole dispatch, before a durable
    // claim. The shared provider must not charge/check it a second time.
    this.provider = new GeminiTextProvider(config);
    instances.add(this);
  }
  close() {
    this.closed = true;
    this.controls.onModuleDestroy();
  }
  private assertActive() {
    if (this.closed) throw new ApplicationPgError('SHUTDOWN');
  }
  private async execute(
    bearer: string,
    kind: 'chat' | 'writing' | 'flashcard',
    key: string,
    input: Record<string, unknown>,
    plan: Record<string, unknown>,
    generate: (
      provider: GeminiTextProvider,
      plan: Record<string, unknown>,
    ) => Promise<unknown>,
  ) {
    this.assertActive();
    let op =
      (await this.journal.observe(bearer, kind, key, input)) ??
      (await this.journal.prepare(bearer, kind, key, input, {
        ...plan,
        model: this.config.model,
      }));
    if (op.plan.model !== this.config.model)
      throw new ConflictException('Effect model conflict');
    if (op.state !== 'PREPARED') {
      const resumed = await this.journal.authority.resumeEffect<unknown>(
        {
          operationId: op.id,
          ownerHash: digest(op.tenant + ':' + op.owner_id),
          requestHash: op.request_sha256,
          model: this.config.model,
        },
        async () => {
          op = await this.journal.recoverClaim(bearer, op);
        },
        async (known) => {
          if (known === undefined) return this.journal.pending();
          await this.journal.externalEvidence?.requireResult(op, known);
          return known;
        },
        async (value) => {
          if (op.state === 'RESULT' || op.state === 'COMPLETE') {
            if (
              !isDeepStrictEqual(
                mapPayloadJson(value),
                mapPayloadJson(op.result),
              )
            )
              throw new ApplicationPgError('IDENTITY');
          } else op = await this.journal.result(bearer, op, value);
        },
      );
      // Absence is not negative execution proof after a partial restore.
      // Gemini has no durable job lookup/idempotent execution contract here.
      // Only positively observed results may recover an existing dispatch.
      if (!resumed) return this.journal.pending();
    }
    if (op.state === 'PREPARED') {
      const guest = await this.journal.transact(bearer, async (tx, owner) => {
        const principal = await new PgUsersRepository(
          this.journal.scope,
        ).findById(tx, owner);
        return principal?.isGuest !== false;
      });
      await this.budget.context.run(
        { owner: op.tenant + ':' + op.owner_id, ip: 'isolated-wp2', guest },
        () =>
          this.budget.run(kind, async () => {
            if (op.state === 'PREPARED') {
              const claim = await this.journal.claim(bearer, op.id);
              if (!claim.claimed) return this.journal.pending();
              op = claim.operation;
            }
            // No database transaction spans provider I/O. Independent H0 admission
            // remains owned by its connection until the RESULT is durably committed.
            await this.journal.authority.createInferenceEffect(
              {
                operationId: op.id,
                ownerHash: digest(op.tenant + ':' + op.owner_id),
                requestHash: op.request_sha256,
                model: this.config.model,
              },
              async () => {
                await this.journal.claimExternalDispatch(op);
                const result = await generate(this.provider, op.plan);
                await this.journal.externalEvidence?.recordResult(op, result);
                return result;
              },
              async (result) => {
                op = await this.journal.result(bearer, op, result);
              },
            );
          }),
      );
    }
    if (op.state !== 'RESULT' && op.state !== 'COMPLETE')
      return this.journal.pending();
    return op;
  }
  async writing(
    bearer: string,
    key: string,
    input: {
      topic: string;
      text: string;
      language: string;
      targetLanguage: string;
    },
  ) {
    dataProperties(input, ['topic', 'text', 'language', 'targetLanguage']);
    const captured = { ...input };
    if (
      !['en', 'tr'].includes(captured.language) ||
      !tryTargetLanguage(captured.targetLanguage) ||
      typeof captured.topic !== 'string' ||
      !captured.topic.length ||
      captured.topic.length > 200 ||
      typeof captured.text !== 'string' ||
      !captured.text.length ||
      captured.text.length > 5000
    )
      throw new BadRequestException();
    for (const v of Object.values(captured)) encodePayloadText(v);
    const op = await this.execute(
      bearer,
      'writing',
      key,
      captured,
      { input: captured },
      (provider, plan) => {
        const p = plan.input as typeof captured;
        return provider.checkWriting(
          p.topic,
          p.text,
          p.language,
          p.targetLanguage,
        );
      },
    );
    if (op.state !== 'COMPLETE')
      await this.journal.transact(bearer, (tx, owner) =>
        this.journal.record(tx, owner, op, 'COMPLETE'),
      );
    return mapPayloadJson(mapPayloadJson(op.result), true);
  }
  private async snapshot(
    tx: IsolatedWriteTx,
    owner: string,
    kind: 'chat' | 'flashcard',
    language?: string,
  ) {
    // Owner locking is the same lock taken by the existing repositories.
    await repositoryQuery(
      this.journal.scope,
      tx,
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [owner],
    );
    const sql =
      kind === 'chat'
        ? "SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) value FROM lc_app.chat_barriers r WHERE user_id=$1 AND target_language=$2"
        : "SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) value FROM lc_app.flashcards r WHERE user_id=$1";
    const r = await repositoryQuery<{ value: unknown }>(
      this.journal.scope,
      tx,
      sql,
      kind === 'chat' ? [owner, language] : [owner],
    );
    return mutationRequestHash({ rows: r.rows[0].value });
  }
  async chat(bearer: string, key: string, input: ChatSendInput) {
    dataProperties(input, ['message', 'language', 'targetLanguage']);
    const value = {
      ...input,
      targetLanguage: tryTargetLanguage(input.targetLanguage ?? 'en'),
    };
    if (
      !value.targetLanguage ||
      !['en', 'tr'].includes(value.language) ||
      typeof value.message !== 'string' ||
      !value.message.length ||
      [...value.message].length > 500
    )
      throw new BadRequestException();
    encodePayloadText(value.message);
    mutationOperationId(key);
    const prior = await this.journal.observe(bearer, 'chat', key, value);
    const fingerprint =
      prior && prior.state !== 'PREPARED'
        ? prior.plan.fingerprint
        : await this.journal.transact(bearer, async (tx, owner) => {
            const receipt = await repositoryQuery(
              this.journal.scope,
              tx,
              "SELECT 1 FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type='ai-send' AND operation_id=$2 AND NOT EXISTS(SELECT 1 FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind='chat' AND operation_id=$2)",
              [owner, key],
            );
            if (receipt.rowCount)
              return mutationFailure('EFFECT_RECEIPT_CONFLICT', 409);
            return this.snapshot(tx, owner, 'chat', value.targetLanguage);
          });
    const op = await this.execute(
      bearer,
      'chat',
      key,
      value,
      { input: value, fingerprint },
      (provider, plan) => {
        const p = plan.input as typeof value;
        if (!p.targetLanguage) throw new ApplicationPgError('CONFIGURATION');
        return provider.generateReply(p.message, p.language, p.targetLanguage);
      },
    );
    return this.complete(bearer, op, async (tx, owner) => {
      const p = op.plan.input as typeof value;
      const state = await this.currentState(tx, owner, op);
      if (
        state !== 'COMPLETE' &&
        (await this.snapshot(tx, owner, 'chat', p.targetLanguage)) !==
          op.plan.fingerprint
      )
        return mutationFailure('EFFECT_INPUT_CHANGED', 409);
      return new PgChatRepository(this.journal.scope, {
        generateReply: () => Promise.resolve(op.result),
      }).send(tx, owner, p, {
        operationId: key,
        dataTimelineId: op.timeline_id,
        legacyReceipts: false,
      });
    });
  }
  async flashcard(bearer: string, key: string, command: FlashcardMutation) {
    dataProperties(command, ['type', 'id', 'input', 'score']);
    if (
      command.type !== 'create-flashcard' &&
      command.type !== 'update-flashcard'
    )
      throw new BadRequestException();
    const captured =
      command.type === 'create-flashcard'
        ? {
            type: command.type,
            input: snapshotFlashcardInput(command.input, true),
          }
        : {
            type: command.type,
            id: command.id,
            input: snapshotFlashcardInput(command.input, false),
          };
    if (
      'id' in captured &&
      (typeof captured.id !== 'string' || !/^[a-f0-9]{24}$/.test(captured.id))
    )
      throw new BadRequestException();
    for (const value of Object.values(captured.input))
      if (typeof value === 'string') encodePayloadText(value);
    const observed = await this.journal.observe(
      bearer,
      'flashcard',
      key,
      captured,
    );
    const prepared =
      observed && observed.state !== 'PREPARED'
        ? {}
        : await this.journal.transact(bearer, async (tx, owner) => {
            const prior = await repositoryQuery<
              Pick<EffectOperation, 'state' | 'plan'>
            >(
              this.journal.scope,
              tx,
              "SELECT state,plan FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind='flashcard' AND operation_id=$2",
              [owner, mutationOperationId(key)],
            );
            // Receipt replay must precede resource lookup: the card may have been
            // deleted since a successful update. execute() still validates the exact
            // request hash, model, tenant and generation before using this operation.
            if (prior.rows[0] && prior.rows[0].state !== 'PREPARED') return {};
            const fingerprint = await this.snapshot(tx, owner, 'flashcard');
            if (prior.rows[0] && prior.rows[0].plan.fingerprint !== fingerprint)
              return mutationFailure('EFFECT_INPUT_CHANGED', 409);
            const receipt = await repositoryQuery(
              this.journal.scope,
              tx,
              "SELECT 1 FROM lc_app.flashcard_operations WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3 AND NOT EXISTS(SELECT 1 FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind='flashcard' AND operation_id=$3)",
              [owner, captured.type, key],
            );
            if (receipt.rowCount)
              return mutationFailure('EFFECT_RECEIPT_CONFLICT', 409);
            let previous: ReturnType<typeof flashcardRow> | undefined;
            if ('id' in captured) {
              const r = await repositoryQuery<Record<string, unknown>>(
                this.journal.scope,
                tx,
                'SELECT * FROM lc_app.flashcards WHERE id=$1 AND user_id=$2',
                [captured.id, owner],
              );
              if (!r.rows[0])
                return mutationFailure('EFFECT_RESOURCE_DENIED', 403);
              previous = flashcardRow(r.rows[0], new Date());
            }
            const word = captured.input.targetWord ?? previous?.targetWord;
            const translation =
              captured.type === 'create-flashcard'
                ? captured.input.turkishTranslation ||
                  captured.input.nativeTranslation ||
                  ''
                : (captured.input.turkishTranslation ??
                  previous?.turkishTranslation);
            const lang = tryTargetLanguage(
              captured.input.targetLanguage ?? previous?.targetLanguage ?? 'en',
            );
            if (
              typeof word !== 'string' ||
              typeof translation !== 'string' ||
              !lang
            )
              return mutationFailure('EFFECT_INPUT_INVALID', 400);
            return { fingerprint, word, translation, language: lang };
          });
    const op = await this.execute(
      bearer,
      'flashcard',
      key,
      captured,
      { command: captured, ...prepared },
      (provider, plan) =>
        provider.generateContext(
          plan.word as string,
          plan.translation as string,
          plan.language as string,
          true,
        ),
    );
    return this.complete(bearer, op, async (tx, owner) => {
      const state = await this.currentState(tx, owner, op);
      if (
        state !== 'COMPLETE' &&
        (await this.snapshot(tx, owner, 'flashcard')) !== op.plan.fingerprint
      )
        return mutationFailure('EFFECT_INPUT_CHANGED', 409);
      return new PgFlashcardsRepository(this.journal.scope, {
        generateContext: (word, translation, language) => {
          if (
            word !== op.plan.word ||
            translation !== op.plan.translation ||
            language !== op.plan.language
          )
            return mutationFailure('EFFECT_INPUT_CHANGED', 409);
          return Promise.resolve(op.result);
        },
      }).mutate(tx, owner, op.plan.command as FlashcardMutation, {
        operationId: key,
        dataTimelineId: op.timeline_id,
        legacyReceipts: false,
      });
    });
  }
  private complete<T>(
    bearer: string,
    op: EffectOperation,
    work: (tx: IsolatedWriteTx, owner: string) => Promise<T>,
  ) {
    return this.journal.transact(bearer, async (tx, owner) => {
      const result = await work(tx, owner);
      if (op.state !== 'COMPLETE')
        await this.journal.record(tx, owner, op, 'COMPLETE');
      return result;
    });
  }
  private async currentState(
    tx: IsolatedWriteTx,
    owner: string,
    op: EffectOperation,
  ) {
    await repositoryQuery(
      this.journal.scope,
      tx,
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [owner],
    );
    const r = await repositoryQuery<{ state: string }>(
      this.journal.scope,
      tx,
      'SELECT state FROM lc_app.wp2_effect_operations WHERE id=$1 AND owner_id=$2',
      [op.id, owner],
    );
    if (!r.rows[0] || !['RESULT', 'COMPLETE'].includes(r.rows[0].state))
      return mutationFailure('EFFECT_OUTCOME_PENDING', 503);
    if (r.rows[0].state === 'COMPLETE') {
      const receipt =
        op.kind === 'chat'
          ? await repositoryQuery(
              this.journal.scope,
              tx,
              "SELECT 1 FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type='ai-send' AND operation_id=$2",
              [owner, op.operation_id],
            )
          : await repositoryQuery(
              this.journal.scope,
              tx,
              'SELECT 1 FROM lc_app.flashcard_operations WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3',
              [
                owner,
                (op.plan.command as FlashcardMutation).type,
                op.operation_id,
              ],
            );
      // COMPLETE and its domain receipt commit together. A missing receipt is
      // inconsistent restore evidence, never permission to execute the mutation.
      if (receipt.rowCount !== 1)
        return mutationFailure('EFFECT_RECEIPT_INCONSISTENT', 503);
    }
    return r.rows[0].state;
  }
}
