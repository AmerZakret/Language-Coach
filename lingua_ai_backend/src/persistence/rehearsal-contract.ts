// Bounded synthetic-only tooling. No Nest provider, startup hook or live URI.
import { createHash } from 'node:crypto';
import { mongo } from 'mongoose';
import { loadApplicationManifest } from './pg-schema';

export const collections = [
  'users',
  'lessons',
  'progresses',
  'progressresets',
  'flashcards',
  'flashcardoperations',
  'communityposts',
  'mutationreceipts',
  'chatmessages',
  'chatbarriers',
  'timelinecontrolevents',
  'timelinecontrol',
  'progressauditrepairs',
] as const;
export type Collection = (typeof collections)[number];
export const limit = {
  bytes: 16 * 1024 * 1024,
  document: 1024 * 1024,
  rows: 5000,
};
export const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
export function plainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const prototype: unknown = Object.getPrototypeOf(v);
  return prototype === Object.prototype || prototype === null;
}
export function reject(code: string): never {
  throw new Error('REHEARSAL_' + code);
}
export function canonical(value: unknown): string {
  let nodes = 0;
  function visit(v: unknown, depth: number): unknown {
    if (++nodes > 200000 || depth > 64) return reject('LIMIT');
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0))
      return v;
    if (Array.isArray(v)) return v.map((x) => visit(x, depth + 1));
    if (!plainObject(v)) return reject('JSON');
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, visit(v[k], depth + 1)]),
    );
  }
  return JSON.stringify(visit(value, 0));
}
export function keys(value: unknown, expected: readonly string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    canonical(Object.keys(value).sort()) !== canonical([...expected].sort())
  )
    reject('SHAPE');
}
export interface SourcePin {
  syntheticId: string;
  timelineId: string;
  controlVersion: number;
}
export interface SourceBundle {
  format: 'LC-SYNTHETIC-BSON-1';
  source: SourcePin;
  schema: string;
  documents: Record<Collection, string[]>;
  inventory: Record<Collection, { count: number; sha256: string }>;
  identity: string;
}
export function sourceBundle(
  raw: Record<Collection, Buffer[]>,
  source: SourcePin,
): string {
  keys(raw, collections);
  const documents = Object.fromEntries(
    collections.map((c) => [c, raw[c].map((b) => b.toString('base64')).sort()]),
  ) as SourceBundle['documents'];
  const inventory = Object.fromEntries(
    collections.map((c) => [
      c,
      {
        count: documents[c].length,
        sha256: digest(canonical(documents[c])),
      },
    ]),
  ) as SourceBundle['inventory'];
  const body = {
    format: 'LC-SYNTHETIC-BSON-1' as const,
    source,
    schema: loadApplicationManifest().digest,
    documents,
    inventory,
  };
  return canonical({ ...body, identity: digest(canonical(body)) });
}
export function parseBundle(bytes: string, pin: SourcePin): SourceBundle {
  if (typeof bytes !== 'string' || Buffer.byteLength(bytes) > limit.bytes)
    reject('LIMIT');
  let b: SourceBundle;
  try {
    b = JSON.parse(bytes) as SourceBundle;
  } catch {
    return reject('JSON');
  }
  if (canonical(b) !== bytes) reject('NONCANONICAL');
  keys(b, ['format', 'source', 'schema', 'documents', 'inventory', 'identity']);
  keys(b.source, ['syntheticId', 'timelineId', 'controlVersion']);
  if (
    b.format !== 'LC-SYNTHETIC-BSON-1' ||
    canonical(b.source) !== canonical(pin) ||
    !/^synthetic-m6-[0-9a-f]{32}$/.test(pin.syntheticId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      pin.timelineId,
    ) ||
    !Number.isSafeInteger(pin.controlVersion) ||
    pin.controlVersion < 0 ||
    pin.controlVersion > Number.MAX_SAFE_INTEGER - 1
  )
    reject('SOURCE_PIN');
  if (b.schema !== loadApplicationManifest().digest) reject('SCHEMA');
  keys(b.documents, collections);
  keys(b.inventory, collections);
  let count = 0;
  for (const c of collections) {
    const docs = b.documents[c];
    if (
      !Array.isArray(docs) ||
      (count += docs.length) > limit.rows ||
      docs.some(
        (s) =>
          typeof s !== 'string' ||
          s.length > Math.ceil(limit.document / 3) * 4 ||
          Buffer.from(s, 'base64').toString('base64') !== s,
      ) ||
      canonical(docs) !== canonical([...docs].sort())
    )
      reject('INVENTORY');
    if (
      canonical(b.inventory[c]) !==
      canonical({ count: docs.length, sha256: digest(canonical(docs)) })
    )
      reject('INVENTORY');
  }
  const { identity, ...body } = b;
  if (identity !== digest(canonical(body))) reject('IDENTITY');
  return b;
}
// Round-trip exact bytes before interpreting BSON: catches duplicate members,
// malformed UTF-8, noncanonical array keys and lossy deserializer projection.
export function readBson(base64: string): Record<string, unknown> {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length > limit.document) reject('DOCUMENT_LIMIT');
  try {
    const doc = mongo.BSON.deserialize(raw, {
      promoteValues: false,
      promoteLongs: false,
    });
    if (!Buffer.from(mongo.BSON.serialize(doc)).equals(raw))
      reject('BSON_ROUNDTRIP');
    return doc;
  } catch {
    return reject('BSON');
  }
}
