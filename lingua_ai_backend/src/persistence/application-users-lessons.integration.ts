import { Client } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { JwtService } from '@nestjs/jwt';
import { InternalServerErrorException } from '@nestjs/common';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import { createDisposableUsersLessons } from './users-lessons.repositories';
import { serializePgUser, type ProfilePatch } from './users.repository';
import { lessonDetail, lessonSummary } from './lessons.repository';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import { tryTargetLanguage } from '../common/target-language';
import type { FoundationTx } from './application-transaction';
import { assertCatalogSemanticParity } from './lesson-order.test-support';
import {
  createHttpHarness,
  observeHttp,
  testOnlyPgHttpAdapters,
  type HttpCase,
  type HttpOutcome,
} from './users-lessons-http.test-support';

type Raw = Record<string, unknown>;
interface Corpus {
  source: string;
  users: { raw: Raw; expected?: unknown; errorStatus?: number }[];
  lessons: { raw: Raw; expected: unknown }[];
  lists: {
    args: { targetLanguage?: string; level?: string };
    expected: unknown;
  }[];
  profile: {
    expected: unknown;
    noOpChangesTimestamp: boolean;
    updatedAtChanged: boolean;
  };
  coercions: { label: string; input?: unknown; observed: unknown }[];
  profileCases: {
    raw: Raw;
    patch: ProfilePatch;
    expected: unknown;
    afterFields: string[];
    hasUpdatedAt: boolean;
    hydrated: Record<string, unknown>;
  }[];
  httpUsers: Raw[];
  httpLessons: Raw[];
  http: { item: HttpCase; expected: HttpOutcome }[];
}
const corpus = JSON.parse(
  readFileSync('/workspace/b1-mongo-parity.json', 'utf8'),
) as Corpus;
const json = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value)) as unknown;
const id = (n: number) =>
  n === 1 ? 'abcdefabcdefabcdefabcdef' : n.toString(16).padStart(24, '0');
const fixture = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
const pools: ApplicationDatabase[] = [];
let admin: Client, name: string;
function password(role: string) {
  const value = process.env[`M3A_${role.toUpperCase()}_PASSWORD`] ?? '';
  if (!value.startsWith('synthetic-m3a-'))
    throw Error('Explicit synthetic fixture required');
  return value;
}
function config(role = 'runtime', extra: NodeJS.ProcessEnv = {}) {
  const url = new URL('postgresql://app-postgres/' + name);
  url.username = 'lc_app_' + role;
  url.password = password(role);
  return applicationPgConfig({
    APPLICATION_PG_MODE: 'foundation-test',
    APPLICATION_PG_DISPOSABLE: 'true',
    APPLICATION_DATABASE_URL: url.toString(),
    APPLICATION_PG_ENVIRONMENT: fixture.environment,
    APPLICATION_PG_STORAGE_IDENTITY: fixture.storageIdentity,
    APPLICATION_PG_INSTANCE_ID: fixture.databaseInstanceId,
    ...extra,
  });
}
function repositories(extra: NodeJS.ProcessEnv = {}) {
  const db = new ApplicationDatabase(config('runtime', extra));
  pools.push(db);
  return {
    db,
    ...createDisposableUsersLessons(db, 'synthetic-users-lessons-tests'),
  };
}
// Synthetic fixture admission ONLY. Fixed table/column allowlists; no exported
// converter or live backup access. Missing and null explicitly become SQL NULL.
const userFields = [
  ['_id', 'id', 'id'],
  ['name', 'name', 'text'],
  ['email', 'email', 'text'],
  ['passwordHash', 'password_hash', 'text'],
  ['isGuest', 'is_guest', 'value'],
  ['level', 'stored_level', 'text'],
  ['totalXp', 'total_xp', 'value'],
  ['progressEpoch', 'progress_epoch', 'value'],
  ['progressWriteRevision', 'progress_write_revision', 'value'],
  ['streak', 'streak', 'value'],
  ['targetLanguage', 'target_language', 'text'],
  ['xpPerLanguage', 'xp_per_language', 'json'],
  ['levelPerLanguage', 'level_per_language', 'json'],
  ['__v', 'document_version', 'value'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const;
const lessonFields = [
  ['_id', 'id', 'id'],
  ['id', 'lesson_id', 'text'],
  ['targetLanguage', 'target_language', 'text'],
  ['title', 'title', 'text'],
  ['description', 'description', 'text'],
  ['category', 'category', 'text'],
  ['difficulty', 'difficulty', 'text'],
  ['level', 'level', 'text'],
  ['order', 'sort_order', 'value'],
  ['duration', 'duration', 'value'],
  ['xpReward', 'xp_reward', 'value'],
  ['questions', 'questions', 'json'],
  ['__v', 'document_version', 'value'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const;
async function admit(table: 'users' | 'lessons', raw: Raw) {
  if (!['users', 'lessons'].includes(table))
    throw Error('Unknown fixture table');
  const fields: readonly (readonly [
    string,
    string,
    'id' | 'text' | 'value' | 'json' | 'date',
  ])[] = table === 'users' ? userFields : lessonFields;
  const meta = {
    v: 1,
    absent: fields
      .filter(([field]) => !Object.hasOwn(raw, field))
      .map(([field]) => field),
    null: fields
      .filter(([field]) => Object.hasOwn(raw, field) && raw[field] === null)
      .map(([field]) => field),
    bsonTypes: {},
    defaultProjection: [],
  };
  const values: unknown[] = fields.map(([field, , kind]) => {
    const value = raw[field];
    if (value === undefined || value === null) return null;
    if (kind === 'text') return encodePayloadText(value as string);
    if (kind === 'json') return JSON.stringify(mapPayloadJson(value));
    if (kind === 'date') return new Date(value as string);
    return value;
  });
  const columns: string[] = fields.map(([, column]) => column);
  columns.push('legacy_meta');
  values.push(JSON.stringify(meta));
  if (table === 'lessons') {
    columns.push('language_key');
    values.push(tryTargetLanguage(raw.targetLanguage) ?? null);
  }
  await admin.query(
    `INSERT INTO lc_app.${table}(${columns.join(',')}) VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')})`,
    values,
  );
}
beforeAll(async () => {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    corpus.source !== 'synthetic-disposable-mongo-users-lessons-v1' ||
    corpus.users.length !== 6 ||
    corpus.lessons.length !== 8 ||
    corpus.lists.length !== 9
  )
    throw Error('Synthetic source oracle required');
  const root = new Client({
    host: 'app-postgres',
    user: 'lc_app_bootstrap',
    password: password('admin'),
    database: 'lc_app_m3a',
    connectionTimeoutMillis: 1000,
    statement_timeout: 5000,
  });
  await root.connect();
  try {
    name = 'lc_app_test_' + randomUUID().replaceAll('-', '');
    if (!/^lc_app_test_[0-9a-f]{32}$/.test(name))
      throw Error('Fixture ID refused');
    await root.query(`CREATE DATABASE ${name} OWNER lc_app_owner`);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    await root.query(
      `GRANT CONNECT ON DATABASE ${name} TO lc_app_migrator,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
    );
    const marker = JSON.stringify({
      purpose: 'language-coach-application-foundation',
      database: name,
      ...fixture,
    });
    await root.query(`COMMENT ON DATABASE ${name} IS '${marker}'`);
  } finally {
    await root.end();
  }
  admin = new Client({
    host: 'app-postgres',
    user: 'lc_app_bootstrap',
    password: password('admin'),
    database: name,
    connectionTimeoutMillis: 1000,
    statement_timeout: 5000,
  });
  admin.on('error', () => undefined);
  await admin.connect();
  await admin.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
  );
  await migrateApplication(config('migrator'), {
    action: 'apply-isolated-application-schema',
    reference: 'synthetic-b1-contracts',
    emptyTargetApproved: true,
    closedAndIsolated: true,
  });
  for (const item of corpus.users) await admit('users', item.raw);
  for (const item of corpus.lessons) await admit('lessons', item.raw);
  console.log(
    'REAL B1 APPLICATION POSTGRESQL:',
    (await admin.query('SHOW server_version')).rows[0],
  );
}, 60000);
afterEach(async () => {
  await Promise.all(pools.splice(0).map((db) => db.close()));
});
afterAll(async () => {
  await admin?.end();
});

describe('non-active Users/Lessons repositories on real PostgreSQL', () => {
  jest.setTimeout(60000);
  it.each(corpus.users.map((item, index) => [index, item] as const))(
    'user source parity %s',
    async (_index, item) => {
      const { users, transactions } = repositories();
      await transactions.run(
        async (tx) => {
          const byId = await users.findById(tx, item.raw._id as string);
          expect(byId).not.toBeNull();
          expect(byId!.passwordHash === item.raw.passwordHash).toBe(true);
          expect(
            (await users.findByEmail(tx, item.raw.email as string))?.id,
          ).toBe(item.raw._id);
          expect(
            (await users.findById(tx, (item.raw._id as string).toUpperCase()))
              ?.id,
          ).toBe(item.raw._id);
          expect(inspect(byId)).toBe('PostgreSQLUserRecord(redacted)');
          expect(Object.keys(byId!)).not.toContain('passwordHash');
          if (item.errorStatus)
            expect(() => serializePgUser(byId!)).toThrow(
              InternalServerErrorException,
            );
          else expect(json(serializePgUser(byId!))).toEqual(item.expected);
          for (const field of ['createdAt', 'updatedAt'] as const) {
            const raw = item.raw[field];
            if (raw === undefined)
              expect(Object.hasOwn(byId!, field)).toBe(false);
            else expect(byId![field]?.toISOString() ?? null).toBe(raw);
          }
        },
        { readOnly: true },
      );
    },
  );
  it.each(corpus.lessons.map((item, index) => [index, item] as const))(
    'lesson source parity %s',
    async (_index, item) => {
      const { lessons, transactions } = repositories();
      const value = await transactions.run(
        (tx) => lessons.findOne(tx, item.raw.id as string),
        { readOnly: true },
      );
      expect(json(lessonDetail(value!))).toEqual(item.expected);
    },
  );
  it.each(corpus.lists.map((item, index) => [index, item] as const))(
    'catalog filtering and explicit source-order disposition %s',
    async (_index, item) => {
      const { lessons, transactions } = repositories();
      const values = await transactions.run(
        (tx) => lessons.findAll(tx, item.args.targetLanguage, item.args.level),
        { readOnly: true },
      );
      const actual = json(values.map(lessonSummary));
      assertCatalogSemanticParity(actual, item.expected);
      if (_index !== 0 && _index !== 7) expect(actual).toEqual(item.expected);
    },
  );
  it('is disabled without explicit disposable composition; read roles cannot construct writers', async () => {
    const disabled = new ApplicationDatabase(applicationPgConfig({}));
    pools.push(disabled);
    expect(() => createDisposableUsersLessons(disabled)).toThrow(
      'APPLICATION_PG_DISABLED',
    );
    const db = new ApplicationDatabase(config());
    pools.push(db);
    expect(() => createDisposableUsersLessons(db)).toThrow(
      'APPLICATION_PG_DISABLED',
    );
    const reference = new ApplicationDatabase(config('reference'));
    pools.push(reference);
    expect(() =>
      createDisposableUsersLessons(reference, 'synthetic-users-lessons-tests'),
    ).toThrow('APPLICATION_PG_DISABLED');
    expect(await db.health()).toBe(true);
  });
  it('creates ObjectId-compatible users, defaults, opaque hashes and unchanged JWT subject strings', async () => {
    const { users, transactions } = repositories();
    const user = await transactions.run((tx) =>
      users.create(tx, {
        name: 'Synthetic Created',
        email: 'new@example.invalid',
        passwordHash: 'synthetic-create-hash',
      }),
    );
    expect(user.id).toMatch(/^[0-9a-f]{24}$/);
    expect(Buffer.from(user.id, 'hex').readUInt32BE(0)).toBeGreaterThan(
      Math.floor(Date.now() / 1000) - 10,
    );
    expect(user.passwordHash === 'synthetic-create-hash').toBe(true);
    expect(serializePgUser(user)).toEqual({
      id: user.id,
      name: 'Synthetic Created',
      email: 'new@example.invalid',
      isGuest: false,
      level: 'Beginner',
      totalXp: 0,
      streak: 0,
      targetLanguage: 'en',
    });
    expect(user.createdAt!.getTime()).toBe(user.updatedAt!.getTime());
    const jwt = new JwtService({ secret: randomBytes(32).toString('hex') });
    expect(
      jwt.verify<{ sub: string }>(
        jwt.sign({ sub: user._id.toString(), email: user.email }),
      ).sub,
    ).toBe(user.id);
  });
  it('preserves exact email uniqueness and handles a concurrent registration race', async () => {
    const { users, transactions } = repositories();
    const results = await Promise.allSettled(
      [1, 2].map((n) =>
        transactions.run((tx) =>
          users.create(tx, {
            name: 'Synthetic Race ' + n,
            email: 'race@example.invalid',
            passwordHash: 'synthetic-race',
          }),
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const failure = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({
      category: 'UNIQUE',
      sqlState: '23505',
    });
    expect(
      await transactions.run(
        (tx) => users.findByEmail(tx, 'RACE@example.invalid'),
        { readOnly: true },
      ),
    ).toBeNull();
  });
  it('updates only the selected owner profile and preserves auth/progress fields', async () => {
    const { users, transactions } = repositories();
    const before = await transactions.run((tx) => users.findById(tx, id(1)));
    const updated = await transactions.run((tx) =>
      users.updateProfile(tx, id(1), {
        name: 'Synthetic Updated',
        targetLanguage: 'German',
      }),
    );
    expect(json(serializePgUser(updated!))).toEqual(corpus.profile.expected);
    expect(updated!.passwordHash === before!.passwordHash).toBe(true);
    expect(updated!.progressEpoch).toBe(before!.progressEpoch);
    expect(updated!.totalXp).toBe(before!.totalXp);
    expect(updated!.createdAt).toEqual(before!.createdAt);
    expect(updated!.updatedAt!.getTime() !== before!.updatedAt!.getTime()).toBe(
      corpus.profile.updatedAtChanged,
    );
    const noop = await transactions.run((tx) =>
      users.updateProfile(tx, id(1), {
        name: 'Synthetic Updated',
        targetLanguage: 'de',
      }),
    );
    expect(noop!.updatedAt!.getTime() !== updated!.updatedAt!.getTime()).toBe(
      corpus.profile.noOpChangesTimestamp,
    );
    expect(
      (await transactions.run((tx) => users.findById(tx, id(2))))!.name,
    ).toBe('Synthetic Missing');
    await expect(
      transactions.run((tx) =>
        users.updateProfile(tx, id(1), { userId: id(2) } as ProfilePatch),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      await transactions.run((tx) =>
        users.updateProfile(tx, id(999), { name: 'Synthetic Missing' }),
      ),
    ).toBeNull();
  });
  it.each(['invalid', 'x'.repeat(24), 'abc', "' OR 1=1--"])(
    'rejects malformed ObjectId %s and releases its transaction',
    async (value) => {
      const { users, transactions, db } = repositories();
      await expect(
        transactions.run((tx) => users.findById(tx, value)),
      ).rejects.toMatchObject({ category: 'CHECK' });
      expect(await db.health()).toBe(true);
      expect(db.metrics().leased).toBe(0);
    },
  );
  it('does not alias logical lesson IDs, unknown users, language filters or SQL-looking input', async () => {
    const { users, lessons, transactions } = repositories();
    await transactions.run(
      async (tx) => {
        expect(await users.findById(tx, id(999))).toBeNull();
        expect(await lessons.findOne(tx, '1')).toBeNull();
        expect((await lessons.findOne(tx, '01'))!.id).toBe('01');
        expect(await lessons.findOne(tx, 'b1_EN_1')).toBeNull();
        expect(await lessons.findOne(tx, "x' OR 1=1--")).not.toBeNull();
        expect(await lessons.findOne(tx, "' OR 1=1--")).toBeNull();
      },
      { readOnly: true },
    );
    await expect(
      transactions.run((tx) => lessons.findAll(tx, 'unsupported')),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('shares one transaction across repositories and rolls back atomically', async () => {
    const { users, lessons, transactions, db } = repositories();
    await expect(
      transactions.run(async (tx) => {
        const user = await users.create(tx, {
          name: 'Synthetic Rollback',
          email: 'rollback@example.invalid',
          passwordHash: 'synthetic-rollback',
        });
        expect((await users.findById(tx, user.id))?.id).toBe(user.id);
        expect(await lessons.findOne(tx, 'b1_en_1')).not.toBeNull();
        throw Error('synthetic-rollback');
      }),
    ).rejects.toMatchObject({ category: 'DATABASE' });
    expect(
      await transactions.run((tx) =>
        users.findByEmail(tx, 'rollback@example.invalid'),
      ),
    ).toBeNull();
    expect(await db.health()).toBe(true);
  });
  it('rejects completed/foreign transaction handles and read-only writes', async () => {
    const one = repositories(),
      other = repositories();
    let expired: FoundationTx | undefined;
    await one.transactions.run(async (tx) => {
      expired = tx;
      await expect(other.users.findById(tx, id(1))).rejects.toMatchObject({
        category: 'TRANSACTION_USAGE',
      });
    });
    await expect(one.users.findById(expired!, id(1))).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
    await expect(
      one.transactions.run(
        (tx) =>
          one.users.create(tx, {
            name: 'Synthetic Readonly',
            email: 'readonly@example.invalid',
            passwordHash: 'synthetic-readonly',
          }),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
  });
  it('keeps runtime catalog writes and DDL forbidden, including invalid JSONB input', async () => {
    const { transactions, db } = repositories();
    await expect(
      transactions.run((tx) =>
        transactions.query(tx, 'INSERT INTO lc_app.lessons(id) VALUES($1)', [
          id(800),
        ]),
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      db.withClient((client) =>
        client.query('ALTER TABLE lc_app.users ADD COLUMN forbidden int'),
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    const raw = corpus.lessons[0].raw;
    await expect(
      admit('lessons', {
        ...raw,
        _id: id(801),
        id: 'invalid-json',
        questions: { unexpected: true },
      }),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admit('lessons', { ...raw, _id: id(802) }),
    ).rejects.toMatchObject({ code: '23505' });
    expect(await db.health()).toBe(true);
  });
  it('bounds a locked profile update, rolls back and leaves its pool usable', async () => {
    const { users, transactions, db } = repositories({
      APPLICATION_PG_LOCK_MS: '50',
      APPLICATION_PG_STATEMENT_MS: '200',
    });
    await admin.query('BEGIN');
    await admin.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      id(1),
    ]);
    try {
      await expect(
        transactions.run((tx) =>
          users.updateProfile(tx, id(1), { name: 'Synthetic Blocked' }),
        ),
      ).rejects.toMatchObject({ category: 'TIMEOUT', sqlState: '55P03' });
    } finally {
      await admin.query('ROLLBACK');
    }
    expect(
      (await transactions.run((tx) => users.findById(tx, id(1))))!.name,
    ).toBe('Synthetic Updated');
    expect(await db.health()).toBe(true);
    expect(db.metrics().leased).toBe(0);
  });
  it('parameterizes creation/profile text and preserves guest isolation fields', async () => {
    const { users, transactions, db } = repositories();
    const value = "Synthetic '); DROP TABLE lc_app.users;--\\\0";
    const guest = await transactions.run((tx) =>
      users.create(tx, {
        name: value,
        email: 'new-guest@guest.lingua.local',
        passwordHash: '!guest-no-password!',
        isGuest: true,
      }),
    );
    expect(guest.name).toBe(value);
    expect(guest.isGuest).toBe(true);
    expect(guest.passwordHash === '!guest-no-password!').toBe(true);
    const changed = await transactions.run((tx) =>
      users.updateProfile(tx, guest.id, { name: value + 'updated' }),
    );
    expect(changed!.name).toBe(value + 'updated');
    expect(changed!.email).toBe(guest.email);
    expect(changed!.isGuest).toBe(true);
    expect(await db.health()).toBe(true);
  });
  it('refuses invalid new users and mass-assignment profile fields before mutation', async () => {
    const { users, transactions } = repositories();
    for (const patch of [
      { email: 'other@example.invalid' },
      { passwordHash: 'replacement' },
      { name: null },
      { targetLanguage: 'unknown' },
    ]) {
      await expect(
        transactions.run((tx) =>
          users.updateProfile(tx, id(1), patch as ProfilePatch),
        ),
      ).rejects.toMatchObject({ category: 'CHECK' });
    }
    await expect(
      transactions.run((tx) =>
        users.create(tx, {
          name: '',
          email: 'invalid@example.invalid',
          passwordHash: 'synthetic-empty',
        }),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      (await transactions.run((tx) => users.findById(tx, id(1))))!.email,
    ).toBe('Case@example.invalid');
  });
  it('fails closed on corrupt deep user maps and inconsistent legacy presence metadata', async () => {
    const { users, transactions, db } = repositories();
    const original = (
      await admin.query<{ xp_per_language: unknown; legacy_meta: unknown }>(
        'SELECT xp_per_language,legacy_meta FROM lc_app.users WHERE id=$1',
        [id(1)],
      )
    ).rows[0];
    try {
      await admin.query(
        'UPDATE lc_app.users SET xp_per_language=$2::jsonb WHERE id=$1',
        [id(1), JSON.stringify({ en: 'not-a-counter' })],
      );
      await expect(
        transactions.run((tx) => users.findById(tx, id(1))),
      ).rejects.toMatchObject({ category: 'CHECK' });
      await admin.query(
        "UPDATE lc_app.users SET xp_per_language=$2::jsonb,legacy_meta=jsonb_set(legacy_meta,'{absent}','[\"unknownField\"]') WHERE id=$1",
        [id(1), JSON.stringify(original.xp_per_language)],
      );
      await expect(
        transactions.run((tx) => users.findById(tx, id(1))),
      ).rejects.toMatchObject({ category: 'CHECK' });
    } finally {
      await admin.query(
        'UPDATE lc_app.users SET xp_per_language=$2::jsonb,legacy_meta=$3::jsonb WHERE id=$1',
        [
          id(1),
          JSON.stringify(original.xp_per_language),
          JSON.stringify(original.legacy_meta),
        ],
      );
    }
    expect(await db.health()).toBe(true);
  });
  it.each(corpus.coercions)('safe typed ID boundary: $label', async (item) => {
    const { users, transactions } = repositories();
    const input = item.label === 'undefined' ? undefined : item.input;
    await expect(
      transactions.run((tx) => users.findById(tx, input as string)),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it.each(corpus.profileCases)(
    'legacy default writeback $raw.email',
    async (item) => {
      await admit('users', item.raw);
      const { users, transactions } = repositories();
      const result = await transactions.run((tx) =>
        users.updateProfile(tx, item.raw._id as string, item.patch),
      );
      expect(json(serializePgUser(result!))).toEqual(item.expected);
      const stored = await admin.query<{ legacy_meta: { absent: string[] } }>(
        'SELECT legacy_meta FROM lc_app.users WHERE id=$1',
        [item.raw._id],
      );
      const keys = userFields
        .map(([field]) => field)
        .filter((field) => !stored.rows[0].legacy_meta.absent.includes(field))
        .sort();
      expect(keys).toEqual(item.afterFields);
      expect(Object.hasOwn(result!, 'updatedAt')).toBe(item.hasUpdatedAt);
      for (const [field, value] of Object.entries(item.hydrated))
        expect(json((result as unknown as Raw)[field])).toEqual(value);
    },
  );
  it('rejects inherited/accessor/symbol input properties without invoking getters', async () => {
    const { users, transactions } = repositories();
    let reads = 0;
    const getter = Object.defineProperty({}, 'name', {
      enumerable: true,
      get() {
        reads++;
        return 'Synthetic';
      },
    });
    for (const patch of [
      Object.create({ name: 'Inherited' }) as ProfilePatch,
      getter,
      { [Symbol('unexpected')]: true },
    ])
      await expect(
        transactions.run((tx) => users.updateProfile(tx, id(1), patch)),
      ).rejects.toMatchObject({ category: 'CHECK' });
    expect(reads).toBe(0);
  });
  it('uses numeric unknown-level weights for prototype-named lesson strings', async () => {
    for (const [i, level] of ['constructor', 'toString', '__proto__'].entries())
      await admit('lessons', {
        ...corpus.lessons[0].raw,
        _id: id(900 + i),
        id: 'r1-prototype-' + i,
        level,
        order: -100 - i,
      });
    const { lessons, transactions } = repositories();
    const actual = await transactions.run((tx) => lessons.findAll(tx, 'en'), {
      readOnly: true,
    });
    const firstUnknown = actual.findIndex(
      (value) =>
        !['Beginner', 'Elementary', 'Pre-Intermediate'].includes(
          value.level ?? '',
        ),
    );
    expect(
      actual
        .slice(0, firstUnknown)
        .every((value) =>
          ['Beginner', 'Elementary', 'Pre-Intermediate'].includes(
            value.level ?? '',
          ),
        ),
    ).toBe(true);
    expect(firstUnknown).toBeGreaterThan(0);
    expect(
      actual
        .slice(firstUnknown)
        .filter((value) => value.id.startsWith('r1-prototype-'))
        .map((value) => value.id),
    ).toEqual(['r1-prototype-2', 'r1-prototype-1', 'r1-prototype-0']);
  });
  it.each([false, true])(
    'only generated-ID conflicts retry; exhaustion is availability failure (always=%s)',
    async (always) => {
      const { users, transactions, db } = repositories();
      const email = always
        ? 'r1-exhausted@example.invalid'
        : 'r1-retried@example.invalid';
      // Fault objects are installed only AFTER the transaction's schema admission
      // and removed after commit/rollback. No production privilege/fence claim.
      try {
        const operation = transactions.run(async (tx) => {
          await admin.query(`CREATE FUNCTION lc_app.r1_id_fault() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF ${always ? 'true' : "current_setting('lc_app.r1_collision',true) IS DISTINCT FROM 'used'"} THEN
          PERFORM set_config('lc_app.r1_collision','used',true); NEW.id:='${id(1)}'; END IF; RETURN NEW; END $$`);
          await admin.query(
            'CREATE TRIGGER r1_id_fault BEFORE INSERT ON lc_app.users FOR EACH ROW EXECUTE FUNCTION lc_app.r1_id_fault()',
          );
          return users.create(tx, {
            name: 'Synthetic Collision',
            email,
            passwordHash: 'synthetic-collision',
          });
        });
        if (always)
          await expect(operation).rejects.toMatchObject({
            category: 'DATABASE',
          });
        else expect((await operation).email).toBe(email);
      } finally {
        await admin.query('DROP TRIGGER IF EXISTS r1_id_fault ON lc_app.users');
        await admin.query('DROP FUNCTION IF EXISTS lc_app.r1_id_fault()');
      }
      expect(await db.health()).toBe(true);
      expect(
        Boolean(await transactions.run((tx) => users.findByEmail(tx, email))),
      ).toBe(!always);
    },
  );
  it('keeps a lost-connection commit uncertain without retrying a repository create', async () => {
    const { users, transactions, db } = repositories();
    let attempts = 0;
    await expect(
      transactions.retryDatabaseOnly(
        async (tx) => {
          attempts++;
          await users.create(tx, {
            name: 'Synthetic Interrupted',
            email: 'r1-interrupted@example.invalid',
            passwordHash: 'synthetic-interrupted',
          });
          const pid = (
            await transactions.query<{ pid: number }>(
              tx,
              'SELECT pg_backend_pid() AS pid',
            )
          ).rows[0].pid;
          await admin.query('SELECT pg_terminate_backend($1)', [pid]);
        },
        { sideEffects: 'none', attempts: 3 },
      ),
    ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
    expect(attempts).toBe(1);
    expect(
      await transactions.run((tx) =>
        users.findByEmail(tx, 'r1-interrupted@example.invalid'),
      ),
    ).toBeNull();
    expect(await db.health()).toBe(true);
    expect(db.metrics().leased).toBe(0);
  });
  describe('test-only actual-controller HTTP adapter differential', () => {
    let harness: Awaited<ReturnType<typeof createHttpHarness>>;
    let httpDb: ApplicationDatabase;
    beforeAll(async () => {
      for (const raw of corpus.httpUsers) await admit('users', raw);
      for (const raw of corpus.httpLessons) await admit('lessons', raw);
      httpDb = new ApplicationDatabase(config());
      const adapters = testOnlyPgHttpAdapters(
        createDisposableUsersLessons(httpDb, 'synthetic-users-lessons-tests'),
      );
      harness = await createHttpHarness(adapters.users, adapters.lessons);
    });
    afterAll(async () => {
      await harness?.app.close();
      await httpDb?.close();
    });
    it.each(corpus.http)('$item.label', async ({ item, expected }) => {
      const actual = await observeHttp(harness, item);
      expect(actual).toEqual(expected);
    });
  });
});
