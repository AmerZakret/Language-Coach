import {
  targetLanguageCode,
  targetLanguageQuery,
  tryTargetLanguage,
} from '../common/target-language';
import type { FoundationTx } from './application-transaction';
import { type Field, mapDomainRow, invalid } from './domain-row-mapping';
import { encodePayloadText } from './pg-row-mapping';
import {
  type DisposableRepositoryScope,
  repositoryQuery,
} from './repository-scope';

export interface LessonRecord {
  _id: string;
  id: string;
  targetLanguage: string;
  title: string;
  description: string;
  category: string;
  difficulty: string;
  level?: string | null;
  order?: number | null;
  duration: number;
  xpReward: number;
  questions?: unknown[] | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export interface LessonsRepository {
  findOne(tx: FoundationTx, logicalId: string): Promise<LessonRecord | null>;
  findAll(
    tx: FoundationTx,
    targetLanguage?: string,
    level?: string,
  ): Promise<LessonRecord[]>;
}
const fields = [
  ['_id', 'id', 'id'],
  ['id', 'lesson_id', 'text'],
  ['targetLanguage', 'target_language', 'text'],
  ['title', 'title', 'text'],
  ['description', 'description', 'text'],
  ['category', 'category', 'text'],
  ['difficulty', 'difficulty', 'text'],
  ['level', 'level', 'text'],
  ['order', 'sort_order', 'number'],
  ['duration', 'duration', 'number'],
  ['xpReward', 'xp_reward', 'counter'],
  ['questions', 'questions', 'json'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
const columns =
  'id,lesson_id,target_language,title,description,category,difficulty,level,sort_order,duration,xp_reward,questions,document_version,created_at,updated_at,legacy_meta';
function lesson(row: Record<string, unknown>): LessonRecord {
  return mapDomainRow(row, fields) as unknown as LessonRecord;
}
export function lessonDetail(record: LessonRecord) {
  return {
    ...record,
    targetLanguage:
      tryTargetLanguage(record.targetLanguage) ?? record.targetLanguage,
  };
}
export function lessonSummary(record: LessonRecord) {
  return {
    id: record.id,
    targetLanguage: targetLanguageCode(record.targetLanguage),
    title: record.title,
    description: record.description,
    category: record.category,
    difficulty: record.difficulty,
    level: record.level,
    order: record.order,
    duration: record.duration,
    xpReward: record.xpReward,
  };
}

export class PgLessonsRepository implements LessonsRepository {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async findOne(tx: FoundationTx, logicalId: string) {
    if (typeof logicalId !== 'string') return invalid();
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `SELECT ${columns} FROM lc_app.lessons WHERE lesson_id=$1`,
      [encodePayloadText(logicalId)],
    );
    return result.rows[0] ? lesson(result.rows[0]) : null;
  }
  async findAll(tx: FoundationTx, targetLanguage?: string, level?: string) {
    if (targetLanguage !== undefined && !tryTargetLanguage(targetLanguage))
      return invalid();
    const language =
      targetLanguage === undefined
        ? undefined
        : targetLanguageQuery(targetLanguage);
    if (level !== undefined && typeof level !== 'string') return invalid();
    // Existing catalog has no pagination and sorts decoded payload in memory.
    // Do not regex/order encoded strings or trust an unverified legacy key.
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `SELECT ${columns} FROM lc_app.lessons ORDER BY created_at ASC NULLS FIRST,id ASC`,
    );
    // Unknown stored strings must never resolve Object.prototype properties.
    const weights = new Map([
      ['Beginner', 1],
      ['Elementary', 2],
      ['Pre-Intermediate', 3],
    ]);
    return result.rows
      .map(lesson)
      .filter(
        (record) =>
          (!language || language.test(record.targetLanguage)) &&
          (!level || record.level === level),
      )
      .sort((a, b) => {
        const weightA = weights.get(a.level ?? '') ?? 99;
        const weightB = weights.get(b.level ?? '') ?? 99;
        return weightA - weightB || (a.order || 0) - (b.order || 0);
      });
  }
}
