import { randomBytes } from 'node:crypto';
import { type Field, invalid, mapDomainRow } from './domain-row-mapping';
import { mapPayloadJson } from './pg-row-mapping';

export const flashcardFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['targetWord', 'target_word', 'text'],
  ['turkishTranslation', 'turkish_translation', 'text'],
  ['targetLanguage', 'target_language', 'text'],
  ['nativeLanguage', 'native_language', 'text'],
  ['nativeTranslation', 'native_translation', 'text'],
  ['exampleSentence', 'example_sentence', 'text'],
  ['note', 'note', 'text'],
  ['interval', 'review_interval', 'number'],
  ['easinessFactor', 'easiness_factor', 'number'],
  ['nextReviewDate', 'next_review_date', 'date'],
  ['reviewCount', 'review_count', 'counter'],
  ['history', 'history', 'json'],
  ['aiContext', 'ai_context', 'json'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export interface FlashcardHistory {
  _id?: string | null;
  date?: Date | null;
  score?: number | null;
}
export interface FlashcardRecord {
  _id: string;
  userId: string;
  targetWord: string;
  turkishTranslation: string;
  targetLanguage?: string | null;
  nativeLanguage?: string | null;
  nativeTranslation?: string | null;
  exampleSentence?: string | null;
  note?: string | null;
  interval?: number | null;
  easinessFactor?: number | null;
  nextReviewDate?: Date | null;
  reviewCount?: number | null;
  history?: (FlashcardHistory | null)[] | null;
  aiContext?: unknown;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export function newFlashcardId() {
  const bytes = randomBytes(12);
  bytes.writeUInt32BE(Math.floor(Date.now() / 1000));
  return bytes.toString('hex');
}
export function flashcardDefaults(now: Date) {
  return {
    interval: 0,
    easinessFactor: 2.5,
    nextReviewDate: new Date(now),
    reviewCount: 0,
    history: [],
  };
}
export function flashcardRow(
  row: Record<string, unknown>,
  now: Date,
): FlashcardRecord {
  const record = mapDomainRow(
    row,
    flashcardFields,
    flashcardDefaults(now),
  ) as unknown as FlashcardRecord;
  if (record.history !== undefined && record.history !== null) {
    if (!Array.isArray(record.history)) return invalid();
    record.history = record.history.map((raw: unknown) => {
      if (raw === null) return null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return invalid();
      const value = raw as Record<string, unknown>;
      if (
        Object.keys(value).some(
          (key) => !['_id', 'date', 'score'].includes(key),
        )
      )
        return invalid();
      const result: FlashcardHistory = {};
      if (value._id === undefined) result._id = newFlashcardId();
      else if (value._id === null) result._id = null;
      else if (
        typeof value._id === 'string' &&
        /^[0-9a-f]{24}$/.test(value._id)
      )
        result._id = value._id;
      else return invalid();
      if (Object.hasOwn(value, 'date')) {
        if (value.date === null) result.date = null;
        else if (
          typeof value.date === 'string' &&
          Number.isFinite(Date.parse(value.date)) &&
          new Date(value.date).toISOString() === value.date
        )
          result.date = new Date(value.date);
        else return invalid();
      }
      if (Object.hasOwn(value, 'score')) {
        if (
          value.score !== null &&
          (typeof value.score !== 'number' || !Number.isFinite(value.score))
        )
          return invalid();
        result.score = value.score;
      }
      return result;
    });
  }
  return record;
}
export function historyPayload(history: (FlashcardHistory | null)[] | null) {
  return mapPayloadJson(
    history?.map((entry) =>
      entry === null
        ? null
        : {
            ...entry,
            ...(entry.date instanceof Date
              ? { date: entry.date.toISOString() }
              : {}),
          },
    ) ?? null,
  );
}
