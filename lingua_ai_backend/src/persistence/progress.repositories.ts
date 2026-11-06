import { randomBytes } from 'node:crypto';
import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import {
  type Field,
  dataProperties,
  invalid,
  legacyMetadata,
  mapDomainRow,
  objectIdParameter,
  present,
  requiredText,
} from './domain-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import { PgUsersRepository, type UserRecord } from './users.repository';
import { PgLessonsRepository } from './lessons.repository';
import {
  targetLanguageQuery,
  tryTargetLanguage,
} from '../common/target-language';
import { deriveLevel } from '../common/xp-level';

// Safe domain classifications survive the M3-A error boundary; no raw inputs.
export class ProgressPersistenceError extends ApplicationPgError {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super('CHECK');
  }
}
const fail = (code: string, status: number): never => {
  throw new ProgressPersistenceError(code, status);
};
const uint = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    return invalid();
  return value;
};
const nextId = () => {
  const bytes = randomBytes(12);
  bytes.writeUInt32BE(Math.floor(Date.now() / 1000));
  return bytes.toString('hex');
};
const progressFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['lessonId', 'lesson_id', 'text'],
  ['status', 'status', 'text'],
  ['score', 'score', 'number'],
  ['targetLanguage', 'target_language', 'text'],
  ['awardedXp', 'awarded_xp', 'counter'],
  ['progressEpoch', 'progress_epoch', 'counter'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
const resetFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['operationId', 'operation_id', 'text'],
  ['expectedEpoch', 'expected_epoch', 'counter'],
  ['progressEpoch', 'progress_epoch', 'counter'],
  ['dataTimelineId', 'data_timeline_id', 'text'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export interface ProgressRecord {
  _id: string;
  userId: string;
  lessonId: string;
  score: number;
  status?: string | null;
  targetLanguage?: string | null;
  awardedXp?: number | null;
  progressEpoch?: number | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export interface ResetRecord {
  _id: string;
  userId: string;
  operationId: string;
  expectedEpoch: number;
  progressEpoch: number;
  dataTimelineId?: string | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export interface CompletionInput {
  lessonId: string;
  score: number;
  progressEpoch: number;
}
// This is fixture provenance, never an authority admission or M4 WriteTx.
export interface SyntheticTimeline {
  dataTimelineId: string;
  legacyReceipts?: boolean;
}
export interface ProgressSnapshot {
  userId: string;
  progressEpoch: number;
  stats: {
    totalXp: number;
    streak?: number | null;
    completedLessonsCount: number;
  };
  completedLessons: {
    lessonId: string;
    score: number;
    awardedXp?: number | null;
    progressEpoch?: number | null;
    completedAt: Date | string;
  }[];
  level: string;
}
export interface ProgressesRepository {
  snapshot(
    tx: FoundationTx,
    ownerId: string,
    language?: string,
  ): Promise<ProgressSnapshot>;
  findByOwner(
    tx: FoundationTx,
    ownerId: string,
    language?: string,
  ): Promise<ProgressRecord[]>;
  complete(
    tx: FoundationTx,
    ownerId: string,
    input: CompletionInput,
  ): Promise<{
    message: string;
    data: {
      userId: string;
      lessonId: string;
      score: number;
      progressEpoch: number;
      targetLanguage: string;
      xpEarned: number;
      newTotalXp: number;
    };
  }>;
}
export interface ProgressResetsRepository {
  findReceipt(
    tx: FoundationTx,
    ownerId: string,
    operationId: string,
  ): Promise<ResetRecord | null>;
  reset(
    tx: FoundationTx,
    ownerId: string,
    expectedEpoch: number,
    operationId: string,
    timeline: SyntheticTimeline,
  ): Promise<ReturnType<typeof resetResult>>;
  recover(
    tx: FoundationTx,
    ownerId: string,
    expectedEpoch: number,
    operationId: string,
    timeline: SyntheticTimeline,
  ): Promise<ReturnType<typeof resetResult>>;
}
function epoch(expected: number, current: number, reset = false) {
  if (
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    (reset && expected >= Number.MAX_SAFE_INTEGER)
  )
    return fail(
      expected === undefined
        ? 'MISSING_PROGRESS_EPOCH'
        : 'INVALID_PROGRESS_EPOCH',
      400,
    );
  if (expected !== current)
    return fail(
      `${expected < current ? 'STALE' : 'FUTURE'}_${reset ? 'RESET' : 'PROGRESS'}_EPOCH`,
      409,
    );
}
function operation(value: string) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value))
    return fail('INVALID_OPERATION_ID', 400);
}
function validateTimeline(value: SyntheticTimeline) {
  dataProperties(value, ['dataTimelineId', 'legacyReceipts']);
  const { dataTimelineId, legacyReceipts } = value;
  if (
    typeof dataTimelineId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      dataTimelineId,
    ) ||
    (legacyReceipts !== undefined && typeof legacyReceipts !== 'boolean')
  )
    return invalid();
  // Capture validated provenance/policy before any database wait. Caller-owned
  // mutable objects must not alter an in-flight receipt decision.
  return Object.freeze({ dataTimelineId, legacyReceipts });
}
function assertReceipt(receipt: ResetRecord, timeline: SyntheticTimeline) {
  if (receipt.dataTimelineId === undefined && timeline.legacyReceipts) return;
  if (receipt.dataTimelineId === undefined)
    return fail('RECEIPT_TIMELINE_UNVERIFIED', 409);
  if (receipt.dataTimelineId !== timeline.dataTimelineId)
    return fail('SERVER_TIMELINE_CHANGED', 409);
}
function resetResult(ownerId: string, expected: number, receipt: ResetRecord) {
  if (receipt.expectedEpoch !== expected)
    return fail('RESET_IDEMPOTENCY_CONFLICT', 409);
  return {
    message: 'Progress successfully reset',
    userId: ownerId,
    progressEpoch: receipt.progressEpoch,
    operationId: receipt.operationId,
    expectedEpoch: receipt.expectedEpoch,
  };
}
function languageXp(user: UserRecord, code: string) {
  return Object.entries(user.xpPerLanguage ?? {}).reduce(
    (sum, [key, value]) =>
      tryTargetLanguage(key) === code ? uint(sum + uint(value)) : sum,
    0,
  );
}
class ProgressOwner {
  readonly users: PgUsersRepository;
  constructor(readonly scope: DisposableRepositoryScope) {
    this.users = new PgUsersRepository(scope);
  }
  async get(tx: FoundationTx, ownerId: string, lock = false) {
    // Principal comes from the trusted test caller; no body-supplied second owner.
    if (typeof ownerId !== 'string' || !/^[0-9a-f]{24}$/i.test(ownerId))
      return fail('AUTHENTICATED_USER_NOT_FOUND', 404);
    const id = objectIdParameter(ownerId);
    if (lock)
      await repositoryQuery(
        this.scope,
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
    const user = await this.users.findById(tx, id);
    if (!user) return fail('AUTHENTICATED_USER_NOT_FOUND', 404);
    return user;
  }
  async meta(tx: FoundationTx, id: string) {
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT legacy_meta FROM lc_app.users WHERE id=$1',
      [id],
    );
    // Preserve the existing B1 validated metadata vocabulary.
    return result.rows[0].legacy_meta as Parameters<typeof present>[0];
  }
}
export class PgProgressesRepository implements ProgressesRepository {
  private readonly owner: ProgressOwner;
  private readonly lessons: PgLessonsRepository;
  constructor(private readonly scope: DisposableRepositoryScope) {
    this.owner = new ProgressOwner(scope);
    this.lessons = new PgLessonsRepository(scope);
  }
  async snapshot(
    tx: FoundationTx,
    ownerId: string,
    language?: string,
  ): Promise<ProgressSnapshot> {
    const isolation = await repositoryQuery(
      this.scope,
      tx,
      "SELECT current_setting('transaction_isolation') AS isolation",
    );
    if (
      !['repeatable read', 'serializable'].includes(
        isolation.rows[0].isolation as string,
      )
    )
      throw new ApplicationPgError('TRANSACTION_USAGE');
    const user = await this.owner.get(tx, ownerId);
    const rows = await this.findByOwner(tx, ownerId, language);
    // Mongo validates the authoritative global total before applying a filter.
    const globalXp = uint(user.totalXp);
    const totalXp =
      language === undefined
        ? globalXp
        : languageXp(user, tryTargetLanguage(language)!);
    const completedLessons = rows.map((row) => ({
      lessonId: row.lessonId,
      score: row.score,
      ...(row.awardedXp !== undefined ? { awardedXp: row.awardedXp } : {}),
      ...(row.progressEpoch !== undefined
        ? { progressEpoch: row.progressEpoch }
        : {}),
      completedAt: row.createdAt || new Date().toISOString(),
    }));
    return {
      userId: user.id,
      progressEpoch: user.progressEpoch ?? 0,
      stats: {
        totalXp,
        streak: user.streak,
        completedLessonsCount: completedLessons.length,
      },
      completedLessons,
      level: deriveLevel(totalXp),
    };
  }
  async findByOwner(tx: FoundationTx, ownerId: string, language?: string) {
    const user = await this.owner.get(tx, ownerId);
    if (language !== undefined && !tryTargetLanguage(language))
      return invalid();
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT * FROM lc_app.progresses WHERE user_id=$1 ORDER BY created_at ASC NULLS FIRST,id ASC',
      [user.id],
    );
    const rows = result.rows.map(
      (row) =>
        mapDomainRow(row, progressFields, {
          status: 'completed',
        }) as unknown as ProgressRecord,
    );
    if (language === undefined) return rows;
    const languagePattern = targetLanguageQuery(language);
    const legacy = new Set(
      (await this.lessons.findAll(tx, language)).map((lesson) => lesson.id),
    );
    return rows.filter(
      (row) =>
        (typeof row.targetLanguage === 'string' &&
          languagePattern.test(row.targetLanguage)) ||
        (!Object.hasOwn(row, 'targetLanguage') && legacy.has(row.lessonId)),
    );
  }
  async complete(tx: FoundationTx, ownerId: string, input: CompletionInput) {
    dataProperties(input, ['lessonId', 'score', 'progressEpoch']);
    const { lessonId, score: submittedScore, progressEpoch } = input;
    requiredText(lessonId);
    if (
      !Number.isInteger(submittedScore) ||
      submittedScore < 0 ||
      submittedScore > 100
    )
      return invalid();
    // App-PG order: owner -> existing progress. Lesson reference reads never lock.
    const user = await this.owner.get(tx, ownerId, true);
    epoch(progressEpoch, user.progressEpoch ?? 0);
    if (user.progressWriteRevision === null) return invalid();
    const revision = uint(uint(user.progressWriteRevision) + 1);
    const lesson = await this.lessons.findOne(tx, lessonId);
    if (!lesson) return fail('LESSON_NOT_FOUND', 404);
    const lang = tryTargetLanguage(lesson.targetLanguage);
    if (!lang) return invalid();
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT * FROM lc_app.progresses WHERE user_id=$1 AND lesson_id=$2 FOR UPDATE',
      [user.id, encodePayloadText(lessonId)],
    );
    const old = result.rows[0];
    let xpEarned = 0;
    let newTotalXp = languageXp(user, lang);
    let score = submittedScore;
    if (!old) {
      xpEarned = uint(lesson.xpReward);
      const total = uint(uint(user.totalXp) + xpEarned);
      newTotalXp = uint(newTotalXp + xpEarned);
      const xp = {
        ...user.xpPerLanguage,
        [lang]: uint(uint(user.xpPerLanguage?.[lang] ?? 0) + xpEarned),
      };
      const levels = {
        ...user.levelPerLanguage,
        [lang]: deriveLevel(newTotalXp),
      };
      await repositoryQuery(
        this.scope,
        tx,
        `INSERT INTO lc_app.progresses(id,user_id,lesson_id,score,target_language,language_key,awarded_xp,progress_epoch)
         VALUES($1,$2,$3,$4,$5,$5,$6,$7)`,
        [
          nextId(),
          user.id,
          encodePayloadText(lessonId),
          submittedScore,
          lang,
          xpEarned,
          progressEpoch,
        ],
      );
      const meta = present(await this.owner.meta(tx, user.id), [
        'totalXp',
        'level',
        'xpPerLanguage',
        'levelPerLanguage',
        'updatedAt',
      ]);
      await repositoryQuery(
        this.scope,
        tx,
        `UPDATE lc_app.users SET total_xp=$2,stored_level=$3,xp_per_language=$4,level_per_language=$5,
         updated_at=clock_timestamp(),legacy_meta=$6 WHERE id=$1`,
        [
          user.id,
          total,
          deriveLevel(total),
          JSON.stringify(mapPayloadJson(xp)),
          JSON.stringify(mapPayloadJson(levels)),
          JSON.stringify(meta),
        ],
      );
    } else {
      const record = mapDomainRow(old, progressFields, {
        status: 'completed',
      }) as unknown as ProgressRecord;
      score = Math.max(submittedScore, record.score);
      if (submittedScore > record.score) {
        const meta = present(legacyMetadata(old.legacy_meta, progressFields), [
          'updatedAt',
        ]);
        await repositoryQuery(
          this.scope,
          tx,
          `UPDATE lc_app.progresses SET score=$3,updated_at=clock_timestamp(),legacy_meta=$4
           WHERE user_id=$1 AND lesson_id=$2`,
          [
            user.id,
            encodePayloadText(lessonId),
            submittedScore,
            JSON.stringify(meta),
          ],
        );
      }
    }
    // Every duplicate contends with reset too. This counter is not __v/epoch.
    const meta = present(await this.owner.meta(tx, user.id), [
      'progressWriteRevision',
      'updatedAt',
    ]);
    await repositoryQuery(
      this.scope,
      tx,
      'UPDATE lc_app.users SET progress_write_revision=$2,updated_at=clock_timestamp(),legacy_meta=$3 WHERE id=$1',
      [user.id, revision, JSON.stringify(meta)],
    );
    return {
      message: 'Lesson marked as completed',
      data: {
        userId: user.id,
        lessonId,
        score,
        progressEpoch,
        targetLanguage: lang,
        xpEarned,
        newTotalXp,
      },
    };
  }
}
export class PgProgressResetsRepository implements ProgressResetsRepository {
  private readonly owner: ProgressOwner;
  constructor(private readonly scope: DisposableRepositoryScope) {
    this.owner = new ProgressOwner(scope);
  }
  async findReceipt(tx: FoundationTx, ownerId: string, operationId: string) {
    operation(operationId);
    const id = objectIdParameter(ownerId);
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT * FROM lc_app.progress_resets WHERE user_id=$1 AND operation_id=$2',
      [id, operationId],
    );
    return result.rows[0]
      ? (mapDomainRow(result.rows[0], resetFields) as unknown as ResetRecord)
      : null;
  }
  private validate(expected: number, key: string, timeline: SyntheticTimeline) {
    operation(key);
    epoch(expected, expected, true);
    return validateTimeline(timeline);
  }
  async recover(
    tx: FoundationTx,
    ownerId: string,
    expected: number,
    key: string,
    timeline: SyntheticTimeline,
  ) {
    const provenance = this.validate(expected, key, timeline);
    const user = await this.owner.get(tx, ownerId);
    const receipt = await this.findReceipt(tx, user.id, key);
    if (!receipt) return fail('RESET_NOT_COMMITTED', 404);
    assertReceipt(receipt, provenance);
    return resetResult(ownerId, expected, receipt);
  }
  async reset(
    tx: FoundationTx,
    ownerId: string,
    expected: number,
    key: string,
    timeline: SyntheticTimeline,
  ) {
    const provenance = this.validate(expected, key, timeline);
    const user = await this.owner.get(tx, ownerId, true);
    // Replay precedes current epoch validation, as in Mongo.
    const receipt = await this.findReceipt(tx, user.id, key);
    if (receipt) {
      assertReceipt(receipt, provenance);
      return resetResult(ownerId, expected, receipt);
    }
    epoch(expected, user.progressEpoch ?? 0, true);
    const inserted = await repositoryQuery(
      this.scope,
      tx,
      `INSERT INTO lc_app.progress_resets(id,user_id,operation_id,expected_epoch,progress_epoch,data_timeline_id)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [
        nextId(),
        user.id,
        key,
        expected,
        expected + 1,
        provenance.dataTimelineId,
      ],
    );
    await repositoryQuery(
      this.scope,
      tx,
      'DELETE FROM lc_app.progresses WHERE user_id=$1',
      [user.id],
    );
    const meta = present(await this.owner.meta(tx, user.id), [
      'totalXp',
      'streak',
      'level',
      'xpPerLanguage',
      'levelPerLanguage',
      'progressEpoch',
      'updatedAt',
    ]);
    await repositoryQuery(
      this.scope,
      tx,
      `UPDATE lc_app.users SET total_xp=0,streak=0,stored_level='Beginner',xp_per_language='{}',
       level_per_language='{}',progress_epoch=$2,updated_at=clock_timestamp(),legacy_meta=$3 WHERE id=$1`,
      [user.id, expected + 1, JSON.stringify(meta)],
    );
    return resetResult(
      ownerId,
      expected,
      mapDomainRow(inserted.rows[0], resetFields) as unknown as ResetRecord,
    );
  }
}

// No DI, HTTP adapter, startup hook, pool, automatic retry or authority access.
export function createDisposableProgress(
  database: ApplicationDatabase,
  confirmation?: 'synthetic-progress-tests',
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  return Object.freeze({
    transactions,
    users: new PgUsersRepository(scope),
    progresses: new PgProgressesRepository(scope),
    resets: new PgProgressResetsRepository(scope),
  });
}
