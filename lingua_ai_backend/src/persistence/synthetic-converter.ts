import { mongo } from 'mongoose';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import { targetLanguageQuery } from '../common/target-language';
import {
  migrationFields,
  communityVirtual,
  type MigrationField,
} from './rehearsal-fields';
import {
  canonical,
  collections,
  digest,
  parseBundle,
  plainObject,
  readBson,
  reject,
  type Collection,
  type SourcePin,
} from './rehearsal-contract';

export type ImportRow = {
  table: string;
  values: Record<string, string | number | boolean | null>;
};
export interface Conversion {
  status: 'COMPLETE' | 'QUARANTINED';
  identity: string;
  source: SourcePin;
  schema: string;
  counts: Record<
    Collection,
    { source: number; accepted: number; quarantined: number }
  >;
  quarantine: {
    collection: Collection;
    ordinal: number;
    rawSha256: string;
    reason: string;
  }[];
  tableCounts: Record<string, number>;
  tableDigests: Record<string, string>;
}
const plans = new WeakMap<Conversion, ImportRow[]>();
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const oid = /^[0-9a-f]{24}$/;
function numeric(v: unknown): number {
  let n: number;
  if (v instanceof mongo.BSON.Int32 || v instanceof mongo.BSON.Double)
    n = v.valueOf();
  else if (v instanceof mongo.BSON.Long) {
    const b = v.toBigInt();
    if (
      b < BigInt(Number.MIN_SAFE_INTEGER) ||
      b > BigInt(Number.MAX_SAFE_INTEGER)
    )
      reject('NUMBER_RANGE');
    n = Number(b);
  } else return reject('NUMBER_TYPE');
  if (!Number.isFinite(n) || Object.is(n, -0)) reject('NUMBER_RANGE');
  return n;
}
function json(v: unknown, path: string, depth = 0): unknown {
  if (depth > 48) reject('JSON_DEPTH');
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (
    v instanceof mongo.BSON.Int32 ||
    v instanceof mongo.BSON.Double ||
    v instanceof mongo.BSON.Long
  )
    return numeric(v);
  if (v instanceof Date && /^history\.\d+\.date$/.test(path)) return date(v);
  if (
    v instanceof mongo.BSON.ObjectId &&
    /^(history|questions)\.\d+\._id$/.test(path)
  )
    return v.toHexString();
  if (Array.isArray(v))
    return v.map((x, i) => json(x, path + '.' + i, depth + 1));
  if (!plainObject(v)) reject('JSON_BSON_TYPE');
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, json(x, path + '.' + k, depth + 1)]),
  );
}
function date(v: unknown): string {
  if (
    !(v instanceof Date) ||
    !Number.isFinite(v.valueOf()) ||
    v.getUTCFullYear() < 1 ||
    v.getUTCFullYear() > 9999
  )
    reject('DATE');
  return v.toISOString();
}
function value(v: unknown, f: MigrationField): string | number | boolean {
  switch (f.kind) {
    case 'oid':
      if (!(v instanceof mongo.BSON.ObjectId)) reject('OBJECT_ID_TYPE');
      return v.toHexString();
    case 'owner':
      if (typeof v !== 'string' || !oid.test(v)) reject('OWNER_TYPE');
      return v;
    case 'uuid':
      if (typeof v !== 'string' || !uuid.test(v)) reject('UUID');
      return v;
    case 'text':
      if (typeof v !== 'string') reject('TEXT');
      return encodePayloadText(v);
    case 'bool':
      if (typeof v !== 'boolean') reject('BOOLEAN');
      return v;
    case 'date':
      return date(v);
    case 'json':
      return canonical(mapPayloadJson(json(v, f.source)));
    case 'uint': {
      const n = numeric(v);
      if (!Number.isSafeInteger(n) || n < 0) reject('UINT');
      return n;
    }
    case 'number':
      return numeric(v);
  }
}
interface RecordPlan {
  c: Collection;
  ordinal: number;
  raw: string;
  doc?: Record<string, unknown>;
  rows: ImportRow[];
  reason?: string;
}
const text = (v: unknown) => {
  if (typeof v !== 'string') reject('TEXT');
  return v;
};
function check(condition: unknown, code: string): asserts condition {
  if (!condition) reject(code);
}
function convertRecord(r: RecordPlan) {
  const d = readBson(r.raw);
  r.doc = d;
  const { c } = r,
    definition = migrationFields[c],
    fields = definition.fields;
  const all =
    c === 'communityposts' ? [...fields, ...communityVirtual] : fields;
  const allowed = all.map((f) => f.source);
  if (c === 'timelinecontrol') allowed.push('singleton');
  check(
    Object.keys(d).every((k) => allowed.includes(k)),
    'UNKNOWN_FIELD',
  );
  const meta = {
    v: 1,
    absent: [] as string[],
    null: [] as string[],
    bsonTypes: {},
    defaultProjection: [],
  };
  const row: ImportRow = { table: definition.table, values: {} };
  for (const f of all) {
    let p: string | number | boolean | null;
    if (!Object.hasOwn(d, f.source) || d[f.source] === null) {
      check(!f.required, 'REQUIRED');
      meta[Object.hasOwn(d, f.source) ? 'null' : 'absent'].push(f.source);
      // JSON null receipt is a completed frozen value; other nullable columns
      // use SQL NULL (object/array CHECK constraints intentionally reject JSON null).
      p =
        c === 'mutationreceipts' && f.source === 'result' && d.result === null
          ? 'null'
          : null;
    } else p = value(d[f.source], f);
    if (!f.column.startsWith('projected_')) row.values[f.column] = p;
  }
  if (c !== 'timelinecontrol') row.values.legacy_meta = canonical(meta);
  if (
    [
      'lessons',
      'progresses',
      'flashcards',
      'chatmessages',
      'communityposts',
    ].includes(c)
  ) {
    const language =
      d[c === 'communityposts' ? 'learningLanguage' : 'targetLanguage'];
    row.values.language_key =
      typeof language === 'string'
        ? (['en', 'de', 'es', 'fr', 'ar'].find((k) =>
            targetLanguageQuery(k).test(language),
          ) ?? null)
        : null;
  }
  // Bound all indexed string keys conservatively; never truncate to fit B-trees.
  for (const k of [
    'email',
    'lesson_id',
    'target_word',
    'target_language',
    'learning_language',
  ]) {
    if (typeof row.values[k] === 'string')
      check(Buffer.byteLength(row.values[k]) <= 512, 'INDEX_KEY_LIMIT');
  }
  if (c === 'users') {
    for (const k of ['name', 'email', 'passwordHash'])
      check(text(d[k]).length, 'EMPTY_REQUIRED');
    for (const k of ['xpPerLanguage', 'levelPerLanguage'])
      if (d[k] != null) {
        const o = json(d[k], k);
        check(o && typeof o === 'object' && !Array.isArray(o), 'MAP');
        check(
          Object.values(o).every((x) =>
            k === 'xpPerLanguage'
              ? Number.isSafeInteger(x) && (x as number) >= 0
              : typeof x === 'string',
          ),
          'MAP_VALUE',
        );
      }
  }
  if (c === 'lessons') {
    check(text(d.id).length, 'LOGICAL_ID');
    if (d.questions != null) check(Array.isArray(d.questions), 'QUESTIONS');
  }
  if (c === 'flashcards' && d.history != null) {
    check(Array.isArray(d.history), 'HISTORY');
    for (const h of d.history as unknown[])
      if (h !== null) {
        check(
          plainObject(h) &&
            Object.keys(h).every((k) => ['_id', 'date', 'score'].includes(k)),
          'HISTORY',
        );
        // Missing nested IDs cause M3 hydrated reads to invent IDs; do not silently
        // turn nondeterministic legacy history into a stable migrated history.
        check(Object.hasOwn(h, '_id'), 'HISTORY_ID_ABSENT');
        const entry = h;
        if (entry._id !== null)
          check(entry._id instanceof mongo.BSON.ObjectId, 'HISTORY_ID_TYPE');
        if (entry.date != null) date(entry.date);
        if (entry.score != null) numeric(entry.score);
      }
  }
  if (c === 'progressresets')
    check(
      row.values.progress_epoch === (row.values.expected_epoch as number) + 1,
      'RESET_INCREMENT',
    );
  if (
    ['progressresets', 'flashcardoperations', 'mutationreceipts'].includes(c)
  ) {
    check(/^[A-Za-z0-9._:-]{1,128}$/.test(text(d.operationId)), 'OPERATION');
    if (Object.hasOwn(d, 'requestHash'))
      check(/^[0-9a-f]{64}$/.test(text(d.requestHash)), 'HASH');
  }
  if (c === 'flashcardoperations')
    check(
      [
        'create-flashcard',
        'update-flashcard',
        'delete-flashcard',
        'review-flashcard',
      ].includes(text(d.operationType)),
      'OPERATION_TYPE',
    );
  if (c === 'mutationreceipts')
    check(
      Object.hasOwn(d, 'result') &&
        [
          'ai-send',
          'ai-clear',
          'community-create',
          'community-update',
          'community-delete',
          'community-reaction',
        ].includes(text(d.operationType)),
      'INCOMPLETE_RECEIPT',
    );
  if (c === 'chatmessages')
    check(['user', 'assistant'].includes(text(d.role)), 'CHAT_ROLE');
  if (c === 'communityposts') {
    check(
      (typeof d.text === 'string' && d.text.length) ||
        (typeof d.imageUrl === 'string' && d.imageUrl.length),
      'POST_CONTENT',
    );
    const likes = d.likes ?? [];
    check(
      Array.isArray(likes) &&
        likes.length <= 5000 &&
        likes.every((x) => typeof x === 'string' && oid.test(x)) &&
        new Set(likes).size === likes.length,
      'LIKES',
    );
    if (d.likesCount != null)
      check(numeric(d.likesCount) === likes.length, 'LIKES_COUNT');
    if (likes.length) check(d.likesCount != null, 'LIKES_COUNT_ABSENT');
    r.rows.push(
      ...likes.map((u, i) => ({
        table: 'community_likes',
        values: { post_id: row.values.id, user_id: u as string, ordinal: i },
      })),
    );
  }
  if (c === 'timelinecontrolevents') {
    const request = json(d.request, 'request') as Record<string, unknown>;
    check(
      request &&
        typeof request === 'object' &&
        !Array.isArray(request) &&
        request.eventId === d._id &&
        uuid.test(text(request.targetTimelineId)) &&
        [
          'initialize',
          'close',
          'install-timeline',
          'open',
          'bind-cutover',
        ].includes(text(request.action)),
      'EVENT_REQUEST',
    );
    check(
      ['OPEN', 'CLOSED'].includes(text(d.resultState)) &&
        (row.values.result_version as number) < Number.MAX_SAFE_INTEGER,
      'EVENT_STATE',
    );
    row.values.action = text(request.action);
    row.values.target_timeline_id = text(request.targetTimelineId);
    row.values.intent_id = null;
    row.values.authority_revision = null;
  }
  if (c === 'timelinecontrol') {
    check(
      d._id === 'global' &&
        d.singleton === 'global' &&
        d.writeState === 'CLOSED',
      'CONTROL_CLOSED',
    );
    check(
      d.sourceTimelineId !== null &&
        (row.values.control_version as number) < Number.MAX_SAFE_INTEGER &&
        (row.values.fence_version as number) < Number.MAX_SAFE_INTEGER,
      'CONTROL_METADATA',
    );
    row.values.authority_revision_floor = 0;
    row.values.last_intent_id = null;
  }
  if (c === 'progressauditrepairs') {
    check(
      d.type === 'derived-level-repair' &&
        ['applied', 'rolled-back'].includes(text(d.status)),
      'REPAIR',
    );
    for (const k of ['beforeFingerprint', 'afterFingerprint'])
      check(/^[0-9a-f]{64}$/.test(text(d[k])), 'HASH');
    check(
      Array.isArray(d.fields) &&
        d.before &&
        typeof d.before === 'object' &&
        !Array.isArray(d.before) &&
        d.after &&
        typeof d.after === 'object' &&
        !Array.isArray(d.after),
      'REPAIR_STATE',
    );
  }
  r.rows.unshift(row);
}
export function rowsForImport(plan: Conversion): ImportRow[] {
  const rows = plans.get(plan);
  if (!rows || plan.status !== 'COMPLETE') reject('QUARANTINE');
  return rows.map((r) => ({ table: r.table, values: { ...r.values } }));
}
export function rowDigest(rows: ImportRow[]): string {
  return digest(
    canonical(
      rows
        .map((r) => r.values)
        .map(canonical)
        .sort(),
    ),
  );
}
export function convertSynthetic(bytes: string, pin: SourcePin): Conversion {
  const b = parseBundle(bytes, pin);
  const records: RecordPlan[] = collections.flatMap((c) =>
    b.documents[c].map((raw, ordinal) => ({ c, ordinal, raw, rows: [] })),
  );
  let outputRows = 0;
  for (const r of records) {
    try {
      convertRecord(r);
    } catch (e) {
      r.reason =
        e instanceof Error && /^REHEARSAL_[A-Z_]+$/.test(e.message)
          ? e.message.slice(10)
          : 'UNSUPPORTED_VALUE';
    }
    outputRows += r.rows.length;
    if (outputRows > 10000) reject('TARGET_ROW_LIMIT');
  }
  // Quarantine every participant in a collision; never select a lucky winner.
  for (const c of collections) {
    const group = records.filter((r) => r.c === c && !r.reason);
    const unique: Record<string, string[][]> = {
      users: [['email']],
      lessons: [['lesson_id']],
      progresses: [['user_id', 'lesson_id']],
      progressresets: [['user_id', 'operation_id']],
      flashcards: [['user_id', 'target_language', 'target_word']],
      flashcardoperations: [['user_id', 'operation_id', 'operation_type']],
      mutationreceipts: [['user_id', 'operation_type', 'operation_id']],
      chatbarriers: [['user_id', 'target_language']],
    };
    for (const cols of [
      [
        c === 'timelinecontrol'
          ? 'singleton'
          : c === 'timelinecontrolevents'
            ? 'event_id'
            : 'id',
      ],
      ...(unique[c] ?? []),
    ]) {
      const seen = new Map<string, RecordPlan[]>();
      for (const r of group) {
        const key = canonical(cols.map((k) => r.rows[0].values[k]));
        seen.set(key, [...(seen.get(key) ?? []), r]);
      }
      for (const rs of seen.values())
        if (rs.length > 1)
          rs.forEach((r) => {
            r.reason = 'COLLISION';
          });
    }
  }
  let changed: boolean;
  do {
    changed = false;
    const users = new Set(
      records
        .filter((r) => r.c === 'users' && !r.reason)
        .map((r) => r.rows[0].values.id),
    );
    const lessons = new Set(
      records
        .filter((r) => r.c === 'lessons' && !r.reason)
        .map((r) => r.rows[0].values.lesson_id),
    );
    const events = new Map(
      records
        .filter((r) => r.c === 'timelinecontrolevents' && !r.reason)
        .map((r) => [r.rows[0].values.event_id, r.rows[0].values]),
    );
    for (const r of records.filter((r) => !r.reason)) {
      const v = r.rows[0].values;
      if (
        (v.user_id != null && !users.has(v.user_id)) ||
        (r.c === 'progresses' && !lessons.has(v.lesson_id)) ||
        r.rows.some(
          (x) => x.table === 'community_likes' && !users.has(x.values.user_id),
        )
      ) {
        r.reason = 'REFERENCE';
        changed = true;
      }
      if (r.c === 'timelinecontrol') {
        const e = events.get(v.last_event_id);
        if (
          !e ||
          e.result_state !== 'CLOSED' ||
          e.target_timeline_id !== pin.timelineId ||
          e.result_version !== pin.controlVersion ||
          v.data_timeline_id !== pin.timelineId ||
          v.control_version !== pin.controlVersion
        ) {
          r.reason = 'SOURCE_GENERATION';
          changed = true;
        }
      }
    }
  } while (changed);
  if (
    records.filter((r) => r.c === 'timelinecontrol' && !r.reason).length !== 1
  ) {
    // Missing control is a dataset error, not a record that can be invented.
    if (!records.some((r) => r.c === 'timelinecontrol'))
      reject('SOURCE_CONTROL_MISSING');
  }
  const rows = records.filter((r) => !r.reason).flatMap((r) => r.rows);
  const tables = [
    ...new Set([
      ...Object.values(migrationFields).map((d) => d.table),
      'community_likes',
    ]),
  ];
  const result: Conversion = {
    status: records.some((r) => r.reason) ? 'QUARANTINED' : 'COMPLETE',
    identity: b.identity,
    source: { ...b.source },
    schema: b.schema,
    counts: Object.fromEntries(
      collections.map((c) => {
        const rs = records.filter((r) => r.c === c);
        return [
          c,
          {
            source: rs.length,
            accepted: rs.filter((r) => !r.reason).length,
            quarantined: rs.filter((r) => r.reason).length,
          },
        ];
      }),
    ) as Conversion['counts'],
    quarantine: records
      .filter((r) => r.reason)
      .map((r) => ({
        collection: r.c,
        ordinal: r.ordinal,
        rawSha256: digest(Buffer.from(r.raw, 'base64')),
        reason: r.reason!,
      })),
    tableCounts: Object.fromEntries(
      tables.map((t) => [t, rows.filter((r) => r.table === t).length]),
    ),
    tableDigests: Object.fromEntries(
      tables.map((t) => [t, rowDigest(rows.filter((r) => r.table === t))]),
    ),
  };
  // Capture private immutable strings, then deep-freeze public evidence.
  plans.set(result, rows);
  const freeze = (v: unknown) => {
    if (v && typeof v === 'object') {
      Object.values(v).forEach(freeze);
      Object.freeze(v);
    }
  };
  freeze(result);
  return result;
}
