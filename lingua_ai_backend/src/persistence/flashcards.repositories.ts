import { isDeepStrictEqual } from 'node:util';
import { maxLength } from 'class-validator';
import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import {
  dataProperties,
  invalid,
  legacyMetadata,
  objectIdParameter,
  present,
} from './domain-row-mapping';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import { PgUsersRepository, type UserRecord } from './users.repository';
import {
  flashcardFields,
  flashcardRow,
  historyPayload,
  newFlashcardId,
  type FlashcardRecord,
} from './flashcard-mapping';
import {
  PgFlashcardOperationsRepository,
  assertCardReceipt,
  captureAdmission,
  cardFailure,
  flashcardRequestHash,
  operationType,
  type FlashcardTestAdmission,
} from './flashcard-operations.repository';
import {
  targetLanguageQuery,
  tryTargetLanguage,
} from '../common/target-language';
import { SrsCalculatorService } from '../flashcards/services/srs-calculator.service';

export interface NewFlashcard {
  targetWord: string;
  turkishTranslation: string;
  targetLanguage: string;
  nativeLanguage?: string | null;
  nativeTranslation?: string | null;
  exampleSentence?: string | null;
  note?: string | null;
}
export interface FlashcardPatch {
  targetWord?: string;
  turkishTranslation?: string;
  targetLanguage?: string;
  nativeLanguage?: string;
  nativeTranslation?: string;
  exampleSentence?: string;
  note?: string;
}
export type FlashcardMutation =
  | { type: 'create-flashcard'; input: NewFlashcard }
  | { type: 'update-flashcard'; id: string; input: FlashcardPatch }
  | { type: 'delete-flashcard'; id: string }
  | { type: 'review-flashcard'; id: string; score: number };
export type FlashcardMutationResult =
  | FlashcardRecord
  | { _id: string }
  | { message: string };
// Synthetic-only dependencies. No production AI/provider implementation is wired.
export interface SyntheticFlashcardEffects {
  generateContext(
    this: void,
    word: string,
    translation: string,
    language: string,
  ): Promise<unknown>;
  now?: () => Date;
}
export interface FlashcardsRepository {
  getAll(
    tx: FoundationTx,
    ownerId: string,
    language?: string,
  ): Promise<FlashcardRecord[]>;
  getDue(
    tx: FoundationTx,
    ownerId: string,
    language?: string,
  ): Promise<FlashcardRecord[]>;
  mutate(
    tx: FoundationTx,
    ownerId: string,
    command: FlashcardMutation,
    admission: FlashcardTestAdmission,
  ): Promise<FlashcardMutationResult>;
}
const inputKeys = [
  'targetWord',
  'turkishTranslation',
  'targetLanguage',
  'nativeLanguage',
  'nativeTranslation',
  'exampleSentence',
  'note',
] as const;
export function snapshotFlashcardInput(
  input: NewFlashcard | FlashcardPatch,
  create: boolean,
) {
  dataProperties(input, inputKeys);
  const result: Record<string, string | null | undefined> = {};
  for (const key of inputKeys) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined;
    const required = [
      'targetWord',
      'turkishTranslation',
      'targetLanguage',
    ].includes(key);
    if (value === undefined && (!create || !required)) continue;
    if (create && !required && value === null) {
      result[key] = null;
      continue;
    }
    if (typeof value !== 'string' || (required && !value.length))
      return invalid();
    const limit =
      key === 'targetWord'
        ? 100
        : key === 'turkishTranslation' || key === 'nativeTranslation'
          ? 200
          : key === 'nativeLanguage'
            ? 64
            : key === 'targetLanguage'
              ? Infinity
              : 500;
    if (
      (Number.isFinite(limit) && !maxLength(value, limit)) ||
      (key === 'targetLanguage' && !tryTargetLanguage(value))
    )
      return invalid();
    result[key] = value;
  }
  return Object.freeze(result);
}
const deleted = () => ({ message: 'Flashcard deleted successfully' });
export class PgFlashcardsRepository implements FlashcardsRepository {
  private readonly users: PgUsersRepository;
  private readonly operations: PgFlashcardOperationsRepository;
  private readonly srs = new SrsCalculatorService();
  constructor(
    private readonly scope: DisposableRepositoryScope,
    private readonly effects: SyntheticFlashcardEffects,
  ) {
    this.users = new PgUsersRepository(scope);
    this.operations = new PgFlashcardOperationsRepository(scope);
  }
  private now() {
    const value = this.effects.now?.() ?? new Date();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      return invalid();
    return new Date(value);
  }
  private async owner(tx: FoundationTx, ownerId: string, lock = false) {
    if (typeof ownerId !== 'string' || !/^[0-9a-f]{24}$/i.test(ownerId))
      return cardFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    const id = objectIdParameter(ownerId);
    if (lock)
      await repositoryQuery(
        this.scope,
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
    const user = await this.users.findById(tx, id);
    if (!user) return cardFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    return user;
  }
  private matches(card: FlashcardRecord, user: UserRecord, language?: string) {
    if (language === undefined) return true;
    const code = tryTargetLanguage(language);
    if (!code) return invalid();
    return (
      (typeof card.targetLanguage === 'string' &&
        targetLanguageQuery(code).test(card.targetLanguage)) ||
      (!Object.hasOwn(card, 'targetLanguage') &&
        tryTargetLanguage(user.targetLanguage ?? 'en') === code)
    );
  }
  private response(card: FlashcardRecord, user: UserRecord) {
    const language = card.targetLanguage ?? user.targetLanguage ?? 'en';
    return { ...card, targetLanguage: tryTargetLanguage(language) ?? language };
  }
  private async list(
    tx: FoundationTx,
    ownerId: string,
    language: string | undefined,
    due: boolean,
  ) {
    if (language !== undefined && !tryTargetLanguage(language))
      return invalid();
    const user = await this.owner(tx, ownerId),
      now = this.now();
    const result = due
      ? await repositoryQuery<Record<string, unknown>>(
          this.scope,
          tx,
          'SELECT * FROM lc_app.flashcards WHERE user_id=$1 AND next_review_date<=$2 ORDER BY next_review_date ASC,id ASC',
          [user.id, now],
        )
      : await repositoryQuery<Record<string, unknown>>(
          this.scope,
          tx,
          'SELECT * FROM lc_app.flashcards WHERE user_id=$1 ORDER BY created_at ASC NULLS FIRST,id ASC',
          [user.id],
        );
    return result.rows
      .map((row) => flashcardRow(row, now))
      .filter((card) => this.matches(card, user, language))
      .map((card) => this.response(card, user));
  }
  getAll(tx: FoundationTx, ownerId: string, language?: string) {
    return this.list(tx, ownerId, language, false);
  }
  getDue(tx: FoundationTx, ownerId: string, language?: string) {
    return this.list(tx, ownerId, language, true);
  }
  private async row(tx: FoundationTx, id: string, lock = false) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      lock
        ? 'SELECT * FROM lc_app.flashcards WHERE id=$1 FOR UPDATE'
        : 'SELECT * FROM lc_app.flashcards WHERE id=$1',
      [id],
    );
    return result.rows[0] ?? null;
  }
  private async context(word: string, translation: string, language: string) {
    const code = tryTargetLanguage(language);
    if (!code) return invalid();
    // Copy the returned JSON immediately; callbacks cannot mutate stored state
    // later. External provider routing/admission is explicitly deferred to M4.
    const value = mapPayloadJson(
      await this.effects.generateContext(word, translation, code),
    );
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return invalid();
    const context = value as Record<string, unknown>;
    if (
      !Array.isArray(context.sentences) ||
      !context.sentences.length ||
      context.sentences.some((x) => typeof x !== 'string') ||
      typeof context.mnemonic !== 'string'
    )
      return invalid();
    return mapPayloadJson(context, true);
  }
  private async save(
    tx: FoundationTx,
    raw: Record<string, unknown>,
    card: FlashcardRecord,
    writes: Map<string, unknown>,
  ) {
    // Mongo hydration can read a missing language, but save() still validates
    // required fields. Do not backfill or acknowledge that failed legacy write.
    for (const field of [
      'targetWord',
      'turkishTranslation',
      'targetLanguage',
    ] as const) {
      const value = writes.has(field) ? writes.get(field) : card[field];
      if (typeof value !== 'string' || !value.length) return invalid();
    }
    const meta = legacyMetadata(raw.legacy_meta, flashcardFields);
    // Persist the defaults from this hydration, including its captured date.
    // Recomputing after an awaited effect changes the source document's value.
    for (const key of [
      'interval',
      'easinessFactor',
      'nextReviewDate',
      'reviewCount',
      'history',
    ] as const)
      if (meta.absent.includes(key) && !writes.has(key))
        writes.set(key, card[key]);
    // Mongoose's default-array save increments __v even on a scalar/no-op edit.
    // Existing arrays keep scalar versions unchanged; review already versions its push.
    if (meta.absent.includes('history') && !writes.has('__v')) {
      if (card.__v === null) return invalid();
      const version = (card.__v ?? 0) + 1;
      if (!Number.isSafeInteger(version)) return invalid();
      writes.set('__v', version);
    }
    if (!writes.size) return card;
    const values: unknown[] = [card._id, card.userId],
      assignments: string[] = [];
    for (const [field, column, kind] of flashcardFields) {
      if (!writes.has(field)) continue;
      const value = writes.get(field);
      values.push(
        value === null
          ? null
          : field === 'history'
            ? JSON.stringify(
                historyPayload((value as FlashcardRecord['history']) ?? null),
              )
            : kind === 'text'
              ? encodePayloadText(value as string)
              : kind === 'json'
                ? JSON.stringify(mapPayloadJson(value))
                : value,
      );
      assignments.push(`${column}=$${values.length}`);
    }
    values.push(JSON.stringify(present(meta, [...writes.keys()])));
    assignments.push(`legacy_meta=$${values.length}`);
    if (writes.has('targetLanguage')) {
      values.push(tryTargetLanguage(writes.get('targetLanguage')) ?? null);
      assignments.push(`language_key=$${values.length}`);
    }
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `UPDATE lc_app.flashcards SET ${assignments.join(',')} WHERE id=$1 AND user_id=$2 RETURNING *`,
      values,
    );
    return flashcardRow(result.rows[0], this.now());
  }
  async mutate(
    tx: FoundationTx,
    ownerId: string,
    command: FlashcardMutation,
    options: FlashcardTestAdmission,
  ): Promise<FlashcardMutationResult> {
    // Capture all caller-owned inputs before first await, including original
    // hash spelling of ID/language and omission versus explicit null.
    dataProperties(command, ['type', 'id', 'input', 'score']);
    const type = operationType(command.type),
      admission = captureAdmission(options);
    dataProperties(
      command,
      type === 'create-flashcard'
        ? ['type', 'input']
        : type === 'update-flashcard'
          ? ['type', 'id', 'input']
          : type === 'review-flashcard'
            ? ['type', 'id', 'score']
            : ['type', 'id'],
    );
    const originalId = 'id' in command ? command.id : undefined;
    const resourceId =
      originalId === undefined ? undefined : objectIdParameter(originalId);
    let input: Readonly<Record<string, string | null | undefined>> = {};
    if (type === 'create-flashcard' || type === 'update-flashcard') {
      if (!('input' in command)) return invalid();
      input = snapshotFlashcardInput(
        command.input,
        type === 'create-flashcard',
      );
    }
    const score = 'score' in command ? command.score : undefined;
    if (
      type === 'review-flashcard' &&
      (!Number.isInteger(score) || score! < 0 || score! > 5)
    )
      return invalid();
    if (type !== 'create-flashcard' && resourceId === undefined)
      return invalid();
    if (typeof ownerId !== 'string' || !/^[0-9a-f]{24}$/i.test(ownerId))
      return cardFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    const principal = objectIdParameter(ownerId);
    const requestInput: Record<string, unknown> =
      type === 'create-flashcard'
        ? { ...input, userId: principal }
        : type === 'update-flashcard'
          ? { ...input, id: originalId }
          : type === 'review-flashcard'
            ? { id: originalId, score }
            : { id: originalId };
    const hash = flashcardRequestHash(requestInput);
    const user = await this.owner(tx, principal, true);
    if (admission.operationId !== undefined) {
      const receipt = await this.operations.findReceipt(
        tx,
        user.id,
        type,
        admission.operationId,
      );
      if (receipt) {
        assertCardReceipt(receipt, admission, hash);
        const raw = await this.row(tx, receipt.resourceId);
        if (raw && raw.user_id !== user.id)
          return cardFailure('FLASHCARD_OWNER_CHANGED', 403);
        if (type === 'delete-flashcard') return deleted();
        return raw
          ? flashcardRow(raw, this.now())
          : { _id: receipt.resourceId };
      }
    }
    let result: FlashcardMutationResult, actualId: string;
    if (type === 'create-flashcard') {
      const language = tryTargetLanguage(input.targetLanguage)!;
      const translation =
        input.turkishTranslation || input.nativeTranslation || '';
      const native = input.nativeTranslation || input.turkishTranslation || '';
      const nativeLanguage = input.nativeLanguage || 'Turkish';
      const candidates = await repositoryQuery<Record<string, unknown>>(
        this.scope,
        tx,
        'SELECT * FROM lc_app.flashcards WHERE user_id=$1 AND target_word=$2 ORDER BY created_at ASC NULLS FIRST,id ASC FOR UPDATE',
        [user.id, encodePayloadText(input.targetWord!)],
      );
      const raw = candidates.rows.find((row) =>
        this.matches(flashcardRow(row, this.now()), user, language),
      );
      if (raw) {
        const card = flashcardRow(raw, this.now()),
          next = this.now();
        const context = await this.context(
          input.targetWord!,
          translation,
          language,
        );
        const writes = new Map<string, unknown>();
        for (const [key, value] of Object.entries({
          turkishTranslation: translation,
          nativeTranslation: native,
          nativeLanguage,
          ...(input.exampleSentence !== undefined
            ? { exampleSentence: input.exampleSentence }
            : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
          nextReviewDate: next,
          aiContext: context,
        }))
          if (!isDeepStrictEqual(card[key as keyof FlashcardRecord], value))
            writes.set(key, value);
        if (writes.size) writes.set('updatedAt', this.now());
        result = await this.save(tx, raw, card, writes);
        actualId = card._id;
      } else {
        const context = await this.context(
            input.targetWord!,
            translation,
            language,
          ),
          now = this.now();
        actualId = newFlashcardId();
        const optional = ['exampleSentence', 'note'] as const;
        const meta = {
          v: 1,
          absent: optional.filter((key) => input[key] === undefined),
          null: optional.filter((key) => input[key] === null),
          bsonTypes: {},
          defaultProjection: [],
        };
        const saved = await repositoryQuery<Record<string, unknown>>(
          this.scope,
          tx,
          `INSERT INTO lc_app.flashcards(id,user_id,target_word,turkish_translation,target_language,language_key,native_language,native_translation,example_sentence,note,ai_context,next_review_date,created_at,updated_at,legacy_meta)
           VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,$11,$11,$12) RETURNING *`,
          [
            actualId,
            user.id,
            encodePayloadText(input.targetWord!),
            encodePayloadText(translation),
            language,
            encodePayloadText(nativeLanguage),
            encodePayloadText(native),
            input.exampleSentence == null
              ? null
              : encodePayloadText(input.exampleSentence),
            input.note == null ? null : encodePayloadText(input.note),
            JSON.stringify(mapPayloadJson(context)),
            now,
            JSON.stringify(meta),
          ],
        );
        result = flashcardRow(saved.rows[0], now);
      }
    } else {
      const raw = await this.row(tx, resourceId!, true);
      if (!raw) return cardFailure('FLASHCARD_NOT_FOUND', 404);
      if (raw.user_id !== user.id)
        return cardFailure('FLASHCARD_FORBIDDEN', 403);
      const card = flashcardRow(raw, this.now());
      actualId = card._id;
      if (type === 'delete-flashcard') {
        await repositoryQuery(
          this.scope,
          tx,
          'DELETE FROM lc_app.flashcards WHERE id=$1 AND user_id=$2',
          [card._id, user.id],
        );
        result = deleted();
      } else if (type === 'review-flashcard') {
        if (!Array.isArray(card.history) || card.__v === null) return invalid();
        const calculated = this.srs.calculate(
          card.easinessFactor as number,
          card.interval as number,
          score!,
        );
        if (
          !Number.isFinite(calculated.newEf) ||
          !Number.isFinite(calculated.newInterval)
        )
          return invalid();
        const now = this.now(),
          due = new Date(now);
        due.setDate(due.getDate() + calculated.newInterval);
        const count = (card.reviewCount || 0) + 1,
          version = (card.__v ?? 0) + 1;
        if (!Number.isSafeInteger(count) || !Number.isSafeInteger(version))
          return invalid();
        const writes = new Map<string, unknown>(
          Object.entries({
            easinessFactor: calculated.newEf,
            interval: calculated.newInterval,
            nextReviewDate: due,
            reviewCount: count,
            history: [
              ...card.history,
              { _id: newFlashcardId(), date: now, score },
            ],
            __v: version,
            updatedAt: now,
          }),
        );
        result = await this.save(tx, raw, card, writes);
      } else {
        const writes = new Map<string, unknown>();
        for (const [key, value] of Object.entries(input)) {
          if (value === undefined) continue;
          if (key === 'targetLanguage') {
            if (
              tryTargetLanguage(card.targetLanguage) !==
              tryTargetLanguage(value)
            )
              writes.set(key, tryTargetLanguage(value));
          } else if (card[key as keyof FlashcardRecord] !== value)
            writes.set(key, value);
        }
        const language =
          writes.get('targetLanguage') ??
          card.targetLanguage ??
          user.targetLanguage ??
          'en';
        const context = await this.context(
          (writes.get('targetWord') ?? card.targetWord) as string,
          (writes.get('turkishTranslation') ??
            card.turkishTranslation) as string,
          language as string,
        );
        if (!isDeepStrictEqual(card.aiContext, context))
          writes.set('aiContext', context);
        if (writes.size) writes.set('updatedAt', this.now());
        result = await this.save(tx, raw, card, writes);
      }
    }
    if (admission.operationId !== undefined)
      await this.operations.insertComplete(tx, user.id, {
        operationType: type,
        operationId: admission.operationId,
        requestHash: hash,
        resourceId: actualId,
        dataTimelineId: admission.dataTimelineId,
      });
    return result;
  }
}
// Deliberately no Nest module/provider or startup hook. One existing DB pool.
export function createDisposableFlashcards(
  database: ApplicationDatabase,
  confirmation: 'synthetic-flashcards-tests' | undefined,
  effects: SyntheticFlashcardEffects,
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  dataProperties(effects, ['generateContext', 'now']);
  if (
    typeof effects.generateContext !== 'function' ||
    (effects.now !== undefined && typeof effects.now !== 'function')
  )
    return invalid();
  const captured = Object.freeze({
    generateContext: effects.generateContext,
    now: effects.now,
  });
  return Object.freeze({
    transactions,
    flashcards: new PgFlashcardsRepository(scope, captured),
    operations: new PgFlashcardOperationsRepository(scope),
  });
}
