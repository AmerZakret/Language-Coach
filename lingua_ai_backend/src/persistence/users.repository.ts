import { randomBytes, randomInt } from 'node:crypto';
import { inspect } from 'node:util';
import { tryTargetLanguage } from '../common/target-language';
import { deriveLevel } from '../common/xp-level';
import type { FoundationTx } from './application-transaction';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import { ApplicationPgError } from './pg-errors';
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
  type DisposableRepositoryScope,
  repositoryQuery,
} from './repository-scope';

export interface UserRecord {
  readonly _id: string;
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly isGuest?: boolean | null;
  readonly level?: string | null;
  readonly totalXp?: number | null;
  readonly progressEpoch?: number | null;
  readonly progressWriteRevision?: number | null;
  readonly streak?: number | null;
  readonly targetLanguage?: string | null;
  readonly xpPerLanguage?: Record<string, number> | null;
  readonly levelPerLanguage?: Record<string, string> | null;
  readonly __v?: number | null;
  readonly createdAt?: Date | null;
  readonly updatedAt?: Date | null;
}
export interface NewUser {
  name: string;
  email: string;
  passwordHash: string;
  isGuest?: boolean;
}
export interface ProfilePatch {
  name?: string;
  targetLanguage?: string;
}
export interface UsersRepository {
  findById(tx: FoundationTx, id: string): Promise<UserRecord | null>;
  findByEmail(tx: FoundationTx, email: string): Promise<UserRecord | null>;
  create(tx: FoundationTx, input: NewUser): Promise<UserRecord>;
  updateProfile(
    tx: FoundationTx,
    ownerId: string,
    patch: ProfilePatch,
  ): Promise<UserRecord | null>;
}
const fields = [
  ['_id', 'id', 'id'],
  ['name', 'name', 'text'],
  ['email', 'email', 'text'],
  ['passwordHash', 'password_hash', 'text'],
  ['isGuest', 'is_guest', 'boolean'],
  ['level', 'stored_level', 'text'],
  ['totalXp', 'total_xp', 'counter'],
  ['progressEpoch', 'progress_epoch', 'counter'],
  ['progressWriteRevision', 'progress_write_revision', 'counter'],
  ['streak', 'streak', 'counter'],
  ['targetLanguage', 'target_language', 'text'],
  ['xpPerLanguage', 'xp_per_language', 'json'],
  ['levelPerLanguage', 'level_per_language', 'json'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
const columns =
  'id,name,email,password_hash,is_guest,stored_level,total_xp,progress_epoch,progress_write_revision,streak,target_language,xp_per_language,level_per_language,document_version,created_at,updated_at,legacy_meta';
const processPart = randomBytes(5);
let counter = randomInt(0x1000000);
function nextObjectId(): string {
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32BE(Math.floor(Date.now() / 1000), 0);
  processPart.copy(bytes, 4);
  bytes.writeUIntBE((counter = (counter + 1) % 0x1000000), 9, 3);
  return bytes.toString('hex');
}
export function serializePgUser(user: UserRecord) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isGuest: user.isGuest === true,
    level: deriveLevel(user.totalXp as number),
    totalXp: user.totalXp,
    streak: user.streak,
    targetLanguage:
      tryTargetLanguage(user.targetLanguage) ?? user.targetLanguage ?? 'en',
  };
}
function userDefaults(): Readonly<Record<string, unknown>> {
  return {
    isGuest: false,
    level: 'Beginner',
    totalXp: 0,
    progressEpoch: 0,
    progressWriteRevision: 0,
    streak: 0,
    targetLanguage: 'en',
    xpPerLanguage: Object.create(null) as Record<string, number>,
    levelPerLanguage: Object.create(null) as Record<string, string>,
  };
}
export function userRecord(row: Record<string, unknown>): UserRecord {
  const data = mapDomainRow(row, fields, userDefaults());
  for (const key of ['xpPerLanguage', 'levelPerLanguage'] as const) {
    const value = data[key];
    if (value === null || value === undefined) continue;
    if (typeof value !== 'object' || Array.isArray(value)) return invalid();
    for (const entry of Object.values(value)) {
      if (
        key === 'xpPerLanguage'
          ? typeof entry !== 'number' ||
            !Number.isSafeInteger(entry) ||
            entry < 0
          : typeof entry !== 'string'
      )
        return invalid();
    }
  }
  const hash = requiredText(data.passwordHash);
  // Passwords remain available to an explicit future auth caller, never JSON,
  // spread, inspect or diagnostics. No opaque hash rewriting/hashing occurs here.
  delete data.passwordHash;
  const record = { ...data, id: data._id } as unknown as UserRecord;
  Object.defineProperties(record, {
    passwordHash: { value: hash, enumerable: false },
    toJSON: { value: () => serializePgUser(record), enumerable: false },
    [inspect.custom]: {
      value: () => 'PostgreSQLUserRecord(redacted)',
      enumerable: false,
    },
  });
  return Object.freeze(record);
}

export class PgUsersRepository implements UsersRepository {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async findById(tx: FoundationTx, id: string) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `SELECT ${columns} FROM lc_app.users WHERE id=$1`,
      [objectIdParameter(id)],
    );
    return result.rows[0] ? userRecord(result.rows[0]) : null;
  }
  async findByEmail(tx: FoundationTx, email: string) {
    if (typeof email !== 'string') return invalid();
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `SELECT ${columns} FROM lc_app.users WHERE email=$1`,
      [encodePayloadText(email)],
    );
    return result.rows[0] ? userRecord(result.rows[0]) : null;
  }
  async create(tx: FoundationTx, input: NewUser) {
    dataProperties(input, ['name', 'email', 'passwordHash', 'isGuest']);
    if (
      !input ||
      typeof input !== 'object' ||
      Object.keys(input).some(
        (key) => !['name', 'email', 'passwordHash', 'isGuest'].includes(key),
      ) ||
      (input.isGuest !== undefined && typeof input.isGuest !== 'boolean')
    )
      return invalid();
    const stamp = new Date();
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await repositoryQuery<Record<string, unknown>>(
        this.scope,
        tx,
        `INSERT INTO lc_app.users(id,name,email,password_hash,is_guest,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$6) ON CONFLICT ON CONSTRAINT users_pk DO NOTHING RETURNING ${columns}`,
        [
          nextObjectId(),
          encodePayloadText(requiredText(input.name)),
          encodePayloadText(requiredText(input.email)),
          encodePayloadText(requiredText(input.passwordHash)),
          input.isGuest ?? false,
          stamp,
        ],
      );
      // Only the named generated-ID collision can allocate a fresh ID. Email
      // conflicts abort normally; no callback/COMMIT/external work is replayed.
      if (result.rows[0]) return userRecord(result.rows[0]);
    }
    // Exhausted generated-ID allocation is not an email-registration conflict.
    throw new ApplicationPgError('DATABASE');
  }
  async updateProfile(tx: FoundationTx, ownerId: string, patch: ProfilePatch) {
    const id = objectIdParameter(ownerId);
    dataProperties(patch, ['name', 'targetLanguage']);
    if (
      !patch ||
      typeof patch !== 'object' ||
      Object.keys(patch).some(
        (key) => !['name', 'targetLanguage'].includes(key),
      )
    )
      return invalid();
    const name =
      patch.name === undefined ? undefined : requiredText(patch.name);
    const language =
      patch.targetLanguage === undefined
        ? undefined
        : tryTargetLanguage(patch.targetLanguage);
    if (patch.targetLanguage !== undefined && !language) return invalid();
    const locked = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `SELECT ${columns} FROM lc_app.users WHERE id=$1 FOR UPDATE`,
      [id],
    );
    if (!locked.rows[0]) return null;
    const current = userRecord(locked.rows[0]);
    const meta = legacyMetadata(locked.rows[0].legacy_meta, fields);
    const changes = [
      ...(name !== undefined &&
      (name !== current.name || meta.absent.includes('name'))
        ? ['name']
        : []),
      ...(language !== undefined &&
      (language !== current.targetLanguage ||
        meta.absent.includes('targetLanguage'))
        ? ['targetLanguage']
        : []),
    ];
    // Real Mongoose save() persists absent hydrated defaults even for an empty
    // patch. Only an explicitly dirty patch touches updatedAt; missing createdAt
    // and version are never fabricated. Present values (including null) stay put.
    const writes = new Map<string, unknown>();
    for (const [field, value] of Object.entries(userDefaults()))
      if (meta.absent.includes(field)) writes.set(field, value);
    if (changes.includes('name')) writes.set('name', name);
    if (changes.includes('targetLanguage'))
      writes.set('targetLanguage', language);
    if (changes.length) writes.set('updatedAt', new Date());
    if (!writes.size) return current;
    const assignments: string[] = [],
      values: unknown[] = [id];
    // Identifiers come ONLY from the fixed reviewed field map, never metadata
    // strings/caller keys. Every selected value remains a bound parameter.
    for (const [field, column, kind] of fields) {
      if (!writes.has(field)) continue;
      const value = writes.get(field);
      values.push(
        kind === 'text'
          ? encodePayloadText(value as string)
          : kind === 'json'
            ? JSON.stringify(mapPayloadJson(value))
            : value,
      );
      assignments.push(`${column}=$${values.length}`);
    }
    values.push(JSON.stringify(present(meta, [...writes.keys()])));
    assignments.push(`legacy_meta=$${values.length}::jsonb`);
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `UPDATE lc_app.users SET ${assignments.join(',')} WHERE id=$1 RETURNING ${columns}`,
      values,
    );
    return userRecord(result.rows[0]);
  }
}
