import { ApplicationPgError } from './pg-errors';
import {
  decodePayloadText,
  mapPayloadJson,
  safeCounter,
} from './pg-row-mapping';

type Kind = 'text' | 'id' | 'counter' | 'number' | 'boolean' | 'date' | 'json';
export type Field = readonly [source: string, column: string, kind: Kind];
export interface LegacyMetadata {
  v: 1;
  absent: string[];
  null: string[];
  bsonTypes: Record<string, unknown>;
  defaultProjection: string[];
}
export function invalid(): never {
  throw new ApplicationPgError('CHECK');
}
export function objectIdParameter(value: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/i.test(value))
    return invalid();
  // Only ObjectId query parameters receive Mongo's existing casting semantics.
  return value.toLowerCase();
}
export function requiredText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return invalid();
  return value;
}
export function dataProperties(
  value: unknown,
  allowed: readonly string[],
): void {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) return invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) return invalid();
  }
}
export function legacyMetadata(
  value: unknown,
  fields: readonly Field[],
): LegacyMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  const meta = value as LegacyMetadata;
  const known = new Set(fields.map((field) => field[0]));
  if (
    meta.v !== 1 ||
    !Array.isArray(meta.absent) ||
    !Array.isArray(meta.null) ||
    !Array.isArray(meta.defaultProjection) ||
    !meta.bsonTypes ||
    typeof meta.bsonTypes !== 'object' ||
    Array.isArray(meta.bsonTypes) ||
    Object.keys(meta.bsonTypes).length !== 0
  )
    return invalid();
  for (const list of [meta.absent, meta.null, meta.defaultProjection]) {
    if (
      list.some((field) => typeof field !== 'string' || !known.has(field)) ||
      new Set(list).size !== list.length
    )
      return invalid();
  }
  if (
    meta.absent.some((field) => meta.null.includes(field)) ||
    meta.defaultProjection.some((field) => !meta.absent.includes(field))
  )
    return invalid();
  return meta;
}

// Hydrated user reads project schema defaults only for documented absence.
// Lean lesson reads omit absent fields. Explicit null is never a default.
export function mapDomainRow(
  row: Record<string, unknown>,
  fields: readonly Field[],
  defaults: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const meta = legacyMetadata(row.legacy_meta, fields);
  const result: Record<string, unknown> = {};
  for (const [name, column, kind] of fields) {
    const value = row[column];
    if (meta.absent.includes(name)) {
      if (value !== null) return invalid();
      if (Object.hasOwn(defaults, name)) result[name] = defaults[name];
      continue;
    }
    if (meta.null.includes(name)) {
      if (value !== null) return invalid();
      result[name] = null;
      continue;
    }
    if (value === null || value === undefined) return invalid();
    switch (kind) {
      case 'text':
        if (typeof value !== 'string') return invalid();
        result[name] = decodePayloadText(value);
        break;
      case 'id':
        if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
          return invalid();
        result[name] = value;
        break;
      case 'counter':
        if (typeof value !== 'string' && typeof value !== 'number')
          return invalid();
        result[name] = safeCounter(value);
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value))
          return invalid();
        result[name] = value;
        break;
      case 'boolean':
        if (typeof value !== 'boolean') return invalid();
        result[name] = value;
        break;
      case 'date':
        if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
          return invalid();
        result[name] = new Date(value.getTime());
        break;
      case 'json':
        result[name] = mapPayloadJson(value, true);
        break;
    }
  }
  return result;
}

export function present(meta: LegacyMetadata, names: string[]): LegacyMetadata {
  return {
    ...meta,
    absent: meta.absent.filter((name) => !names.includes(name)),
    null: meta.null.filter((name) => !names.includes(name)),
    defaultProjection: meta.defaultProjection.filter(
      (name) => !names.includes(name),
    ),
  };
}
