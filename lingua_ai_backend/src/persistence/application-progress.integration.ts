import { Client } from 'pg';
import { FixtureDatabases } from './fixture-databases.test-support';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import { createDisposableProgress } from './progress.repositories';
import { createDisposableProgressAuditReader } from './progress-audit-repairs.repository';
import { ApplicationPgError } from './pg-errors';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import {
  progressContract,
  normalizeProgressContract,
  progressMembership,
  progressLessons,
  PROGRESS_OWNER,
  PROGRESS_OTHER,
  PROGRESS_TIMELINE,
} from './progress-contract.test-support';
import type { FoundationTx } from './application-transaction';

type Raw = Record<string, unknown>;
const corpus = JSON.parse(
  readFileSync('/workspace/b2-mongo-parity.json', 'utf8'),
) as {
  source: string;
  contract: unknown;
  legacyRows: Raw[];
  legacy: unknown;
  audit: Raw;
  auditRolledBack: Raw;
  r1: { owner: string; rows: Raw[]; language: unknown };
};
const identity = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
const timeline = { dataTimelineId: PROGRESS_TIMELINE };
const pools: ApplicationDatabase[] = [];
let admin: Client, name: string;
function password(role: string) {
  const value = process.env[`M3A_${role.toUpperCase()}_PASSWORD`] ?? '';
  if (!value.startsWith('synthetic-m3a-'))
    throw Error('Synthetic credentials required');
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
    APPLICATION_PG_ENVIRONMENT: identity.environment,
    APPLICATION_PG_STORAGE_IDENTITY: identity.storageIdentity,
    APPLICATION_PG_INSTANCE_ID: identity.databaseInstanceId,
    ...extra,
  });
}
function repositories(extra: NodeJS.ProcessEnv = {}) {
  const db = new ApplicationDatabase(config('runtime', extra));
  pools.push(db);
  return { db, ...createDisposableProgress(db, 'synthetic-progress-tests') };
}
async function owner(
  id = randomUUID().replaceAll('-', '').slice(0, 24),
  xp = 0,
) {
  await admin.query<Record<string, unknown>>(
    `INSERT INTO lc_app.users(id,name,email,password_hash,total_xp,xp_per_language,progress_write_revision)
    VALUES($1,'Synthetic progress',$2,$3,$4,$5,$6)`,
    [
      id,
      id + '@example.invalid',
      '!guest-no-password!',
      xp,
      JSON.stringify(xp ? { English: 20, en: 10 } : {}),
      xp ? 7 : 0,
    ],
  );
  return id;
}
const fixtureDatabases = new FixtureDatabases();

beforeAll(async () => {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    corpus.source !== 'synthetic-mongo-progress-v1'
  )
    throw Error('Explicit synthetic corpus required');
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
    expect(
      (await root.query<{ server_version: string }>('SHOW server_version'))
        .rows[0].server_version,
    ).toMatch(/^17\.9\b/);
    name = await fixtureDatabases.create(root);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    await root.query(
      `GRANT CONNECT ON DATABASE ${name} TO lc_app_migrator,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
    );
    const marker = JSON.stringify({
      purpose: 'language-coach-application-foundation',
      database: name,
      ...identity,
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
  await admin.query<Record<string, unknown>>(
    'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
  );
  await migrateApplication(config('migrator'), {
    action: 'apply-isolated-application-schema',
    reference: 'synthetic-b2-contracts',
    emptyTargetApproved: true,
    closedAndIsolated: true,
  });
  for (const [index, item] of progressLessons.entries())
    await admin.query<Record<string, unknown>>(
      `INSERT INTO lc_app.lessons(id,lesson_id,target_language,title,description,category,difficulty,duration,xp_reward,level,sort_order)
     VALUES($1,$2,$3,$2,'fixture','Grammar','Easy',5,$4,'Beginner',0)`,
      [
        (index + 1).toString(16).padStart(24, '0'),
        encodePayloadText(item.id),
        item.targetLanguage,
        item.xpReward,
      ],
    );
  console.log('REAL B2 POSTGRESQL 17.9; isolated database:', name);
}, 60000);
afterEach(async () => {
  await Promise.all(pools.splice(0).map((db) => db.close()));
});
afterAll(async () => {
  try {
    await admin?.end();
  } finally {
    await fixtureDatabases.dispose();
  }
});
const complete = (
  r: ReturnType<typeof repositories>,
  id: string,
  score = 73,
  epoch = 0,
  lessonId = 'one',
) =>
  r.transactions.run((tx) =>
    r.progresses.complete(tx, id, { lessonId, score, progressEpoch: epoch }),
  );
const reset = (
  r: ReturnType<typeof repositories>,
  id: string,
  expected = 0,
  key = 'reset',
) =>
  r.transactions.run((tx) => r.resets.reset(tx, id, expected, key, timeline));
async function waitForLock() {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const result = await admin.query<Record<string, unknown>>(
      "SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND usename='lc_app_runtime' AND wait_event_type='Lock'",
      [name],
    );
    if (result.rowCount) return;
    await delay(10);
  }
  throw Error('Expected real lock contention not observed');
}
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('isolated PostgreSQL progress persistence', () => {
  jest.setTimeout(60000);
  it('captures completion values before waiting for the owner lock', async () => {
    const r = repositories();
    const id = await owner();
    const held = gate(),
      release = gate();
    const first = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await Promise.race([held.promise, first]);
    const input = { lessonId: 'one', score: 73, progressEpoch: 0 };
    const second = r.transactions
      .run((tx) => r.progresses.complete(tx, id, input))
      .catch((error: unknown) => error);
    try {
      await waitForLock();
      input.lessonId = 'german';
      input.score = 101;
      input.progressEpoch = 1;
    } finally {
      release.open();
    }
    await first;
    expect(await second).toMatchObject({
      data: { lessonId: 'one', score: 73, progressEpoch: 0, xpEarned: 50 },
    });
  });
  it('captures reset provenance and legacy policy before waiting for the owner lock', async () => {
    const r = repositories();
    const id = await owner();
    const held = gate(),
      release = gate();
    await admin.query(
      `INSERT INTO lc_app.progress_resets(id,user_id,operation_id,expected_epoch,progress_epoch,data_timeline_id,legacy_meta)
      VALUES($1,$2,'legacy',0,1,NULL,$3)`,
      [
        randomUUID().replaceAll('-', '').slice(0, 24),
        id,
        JSON.stringify({
          v: 1,
          absent: ['dataTimelineId'],
          null: [],
          bsonTypes: {},
          defaultProjection: [],
        }),
      ],
    );
    const first = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await Promise.race([held.promise, first]);
    const scope = { dataTimelineId: PROGRESS_TIMELINE, legacyReceipts: false };
    const second = r.transactions
      .run((tx) => r.resets.reset(tx, id, 0, 'legacy', scope))
      .catch((error: unknown) => error);
    try {
      await waitForLock();
      scope.legacyReceipts = true;
    } finally {
      release.open();
    }
    await first;
    expect(await second).toMatchObject({ code: 'RECEIPT_TIMELINE_UNVERIFIED' });
    expect(
      await r.transactions.run((tx) => r.users.findById(tx, id)),
    ).toMatchObject({ progressEpoch: 0 });
  });
  it('matches Mongo regex language membership and exact stored millisecond timestamps', async () => {
    const r = repositories();
    const id = await owner(corpus.r1.owner);
    await admin.query(
      'UPDATE lc_app.users SET xp_per_language=$2 WHERE id=$1',
      [id, JSON.stringify({ en: 20 })],
    );
    for (const row of corpus.r1.rows)
      await admin.query(
        `INSERT INTO lc_app.progresses
      (id,user_id,lesson_id,score,status,target_language,awarded_xp,progress_epoch,document_version,created_at,updated_at,legacy_meta)
      VALUES($1,$2,$3,$4,$5,$6,NULL,NULL,NULL,$7,NULL,$8)`,
        [
          row._id,
          id,
          row.lessonId,
          row.score,
          row.status,
          encodePayloadText(row.targetLanguage as string),
          new Date(row.createdAt as string),
          JSON.stringify({
            v: 1,
            absent: ['awardedXp', 'progressEpoch', '__v', 'updatedAt'],
            null: [],
            bsonTypes: {},
            defaultProjection: [],
          }),
        ],
      );
    const result = await r.transactions.run(
      (tx) => r.progresses.snapshot(tx, id, 'en'),
      { isolation: 'REPEATABLE READ', readOnly: true },
    );
    expect(JSON.parse(JSON.stringify(result)) as unknown).toEqual(
      corpus.r1.language,
    );
  });
  it('rejects corrupt global XP even on a language-filtered snapshot as Mongo does', async () => {
    const r = repositories();
    const id = await owner();
    await admin.query(
      'UPDATE lc_app.users SET total_xp=NULL,legacy_meta=$2 WHERE id=$1',
      [
        id,
        JSON.stringify({
          v: 1,
          absent: [],
          null: ['totalXp'],
          bsonTypes: {},
          defaultProjection: [],
        }),
      ],
    );
    await expect(
      r.transactions.run((tx) => r.progresses.snapshot(tx, id, 'en'), {
        isolation: 'REPEATABLE READ',
        readOnly: true,
      }),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('matches actual Mongo service results/errors, reset replay after newer reset, aggregates and revisions', async () => {
    const r = repositories();
    await owner(PROGRESS_OWNER, 30);
    const result = await progressContract({
      complete: (lessonId, score, progressEpoch) =>
        r.transactions.run((tx) =>
          r.progresses.complete(tx, PROGRESS_OWNER, {
            lessonId,
            score,
            progressEpoch,
          }),
        ),
      reset: (epoch, key) => reset(r, PROGRESS_OWNER, epoch, key),
      recover: (epoch, key) =>
        r.transactions.run((tx) =>
          r.resets.recover(tx, PROGRESS_OWNER, epoch, key, timeline),
        ),
      snapshot: (language) =>
        r.transactions.run(
          (tx) => r.progresses.snapshot(tx, PROGRESS_OWNER, language),
          { isolation: 'REPEATABLE READ', readOnly: true },
        ),
      state: () =>
        r.transactions.run(async (tx) => {
          const u = (await r.users.findById(tx, PROGRESS_OWNER))!;
          return {
            totalXp: u.totalXp,
            level: u.level,
            progressEpoch: u.progressEpoch,
            progressWriteRevision: u.progressWriteRevision,
            streak: u.streak,
            xpPerLanguage: u.xpPerLanguage,
            levelPerLanguage: u.levelPerLanguage,
            __v: u.__v,
          };
        }),
    });
    expect(progressMembership(normalizeProgressContract(result))).toEqual(
      progressMembership(corpus.contract),
    );
  });
  it('matches legacy missing/null, fractional/negative stored scores and absent-language fallback', async () => {
    const r = repositories();
    for (const raw of corpus.legacyRows) {
      const fields = [
        'status',
        'targetLanguage',
        'awardedXp',
        'progressEpoch',
        '__v',
        'createdAt',
        'updatedAt',
      ];
      const meta = {
        v: 1,
        absent: fields.filter((key) => !Object.hasOwn(raw, key)),
        null: fields.filter((key) => raw[key] === null),
        bsonTypes: {},
        defaultProjection: [],
      };
      await admin.query<Record<string, unknown>>(
        `INSERT INTO lc_app.progresses(id,user_id,lesson_id,score,status,target_language,awarded_xp,progress_epoch,document_version,created_at,updated_at,legacy_meta)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          raw._id,
          PROGRESS_OWNER,
          raw.lessonId,
          raw.score,
          raw.status ?? null,
          raw.targetLanguage ?? null,
          raw.awardedXp ?? null,
          raw.progressEpoch ?? null,
          raw.__v ?? null,
          raw.createdAt ? new Date(raw.createdAt as string) : null,
          raw.updatedAt ? new Date(raw.updatedAt as string) : null,
          JSON.stringify(meta),
        ],
      );
    }
    const result = await r.transactions.run(
      async (tx) => ({
        global: await r.progresses.snapshot(tx, PROGRESS_OWNER),
        language: await r.progresses.snapshot(tx, PROGRESS_OWNER, 'en'),
      }),
      { isolation: 'REPEATABLE READ', readOnly: true },
    );
    expect(progressMembership(normalizeProgressContract(result))).toEqual(
      progressMembership(corpus.legacy),
    );
    const rows = await r.transactions.run((tx) =>
      r.progresses.findByOwner(tx, PROGRESS_OWNER),
    );
    expect(rows.find((row) => row.lessonId === 'legacy')).toMatchObject({
      status: 'in-progress',
      score: 12.5,
    });
    expect(
      Object.hasOwn(
        rows.find((row) => row.lessonId === 'legacy')!,
        'awardedXp',
      ),
    ).toBe(false);
    expect(rows.find((row) => row.lessonId === 'one')).toMatchObject({
      awardedXp: null,
      progressEpoch: null,
    });
  });
  it('requires a consistent snapshot transaction', async () => {
    const r = repositories();
    const id = await owner();
    await expect(
      r.transactions.run((tx) => r.progresses.snapshot(tx, id)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
  });
  it('keeps owner statistics and completion rows in one snapshot across a committed reset', async () => {
    const r = repositories();
    const id = await owner();
    await complete(r, id);
    const pinned = gate(),
      release = gate();
    const reader = r.transactions.run(
      async (tx) => {
        await r.users.findById(tx, id);
        pinned.open();
        await release.promise;
        return r.progresses.snapshot(tx, id);
      },
      { isolation: 'REPEATABLE READ', readOnly: true },
    );
    await Promise.race([pinned.promise, reader]);
    try {
      await reset(r, id);
    } finally {
      release.open();
    }
    expect(await reader).toMatchObject({
      progressEpoch: 0,
      stats: { totalXp: 50, completedLessonsCount: 1 },
      completedLessons: [{ lessonId: 'one' }],
    });
    expect(
      await r.transactions.run((tx) => r.progresses.snapshot(tx, id), {
        isolation: 'REPEATABLE READ',
        readOnly: true,
      }),
    ).toMatchObject({
      progressEpoch: 1,
      stats: { totalXp: 0, completedLessonsCount: 0 },
      completedLessons: [],
    });
  });
  it('creates one award under six concurrent completions, retains maximum score and increments every revision', async () => {
    const r = repositories();
    const id = await owner();
    const results = await Promise.all(
      [10, 90, 50, 20, 100, 73].map((score) => complete(r, id, score)),
    );
    expect(results.reduce((sum, item) => sum + item.data.xpEarned, 0)).toBe(50);
    await r.transactions.run(async (tx) => {
      expect(await r.progresses.findByOwner(tx, id)).toMatchObject([
        { score: 100, awardedXp: 50, __v: 0 },
      ]);
      expect(await r.users.findById(tx, id)).toMatchObject({
        totalXp: 50,
        progressWriteRevision: 6,
      });
    });
  });
  it('preserves different-lesson aggregates under concurrent awards', async () => {
    const r = repositories();
    const id = await owner();
    await Promise.all(
      ['one', 'german', 'legacy'].map((lesson) =>
        complete(r, id, 73, 0, lesson),
      ),
    );
    await r.transactions.run(async (tx) =>
      expect(await r.users.findById(tx, id)).toMatchObject({
        totalXp: 150,
        xpPerLanguage: { en: 70, de: 80 },
        progressWriteRevision: 3,
      }),
    );
  });
  it.each([false, true])(
    'reset first blocks stale completion (existing=%s)',
    async (existing) => {
      const r = repositories();
      const id = await owner();
      if (existing) await complete(r, id);
      const held = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        await r.resets.reset(tx, id, 0, 'race', timeline);
        held.open();
        await release.promise;
      });
      await Promise.race([held.promise, first]);
      const second = complete(r, id, 99).then(
        () => ({ code: 'unexpected' }),
        (error: unknown) => error,
      );
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await first;
      expect(await second).toMatchObject({
        code: 'STALE_PROGRESS_EPOCH',
        status: 409,
      });
      await r.transactions.run(async (tx) => {
        expect(await r.progresses.findByOwner(tx, id)).toEqual([]);
        expect(await r.users.findById(tx, id)).toMatchObject({
          totalXp: 0,
          progressEpoch: 1,
        });
      });
    },
  );
  it.each([false, true])(
    'completion first serializes before reset (duplicate=%s)',
    async (duplicate) => {
      const r = repositories();
      const id = await owner();
      if (duplicate) await complete(r, id);
      const held = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        await r.progresses.complete(tx, id, {
          lessonId: 'one',
          score: 99,
          progressEpoch: 0,
        });
        held.open();
        await release.promise;
      });
      await Promise.race([held.promise, first]);
      const second = reset(r, id).catch((error: unknown) => error);
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await first;
      expect(await second).toMatchObject({ progressEpoch: 1 });
      expect(
        await r.transactions.run((tx) => r.progresses.findByOwner(tx, id)),
      ).toEqual([]);
    },
  );
  it('serializes same-key reset retries and rejects different-key stale resets', async () => {
    const r = repositories();
    const id = await owner();
    await complete(r, id);
    const results = await Promise.all([
      reset(r, id),
      reset(r, id),
      reset(r, id),
    ]);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    await expect(reset(r, id, 0, 'different')).rejects.toMatchObject({
      code: 'STALE_RESET_EPOCH',
    });
    expect(
      (
        await admin.query<Record<string, unknown>>(
          'SELECT count(*)::int AS n FROM lc_app.progress_resets WHERE user_id=$1',
          [id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it('rolls back progress, aggregates, revision, receipt and deletion together', async () => {
    const r = repositories();
    const id = await owner();
    await expect(
      r.transactions.run(async (tx) => {
        await r.progresses.complete(tx, id, {
          lessonId: 'one',
          score: 73,
          progressEpoch: 0,
        });
        throw new ApplicationPgError('ABORTED');
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect(
      await r.transactions.run((tx) => r.progresses.findByOwner(tx, id)),
    ).toEqual([]);
    await complete(r, id);
    await expect(
      r.transactions.run(async (tx) => {
        await r.resets.reset(tx, id, 0, 'abort', timeline);
        throw new ApplicationPgError('ABORTED');
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    await r.transactions.run(async (tx) => {
      expect(await r.resets.findReceipt(tx, id, 'abort')).toBeNull();
      expect(await r.users.findById(tx, id)).toMatchObject({
        totalXp: 50,
        progressEpoch: 0,
        progressWriteRevision: 1,
      });
      expect(await r.progresses.findByOwner(tx, id)).toHaveLength(1);
    });
  });
  it('bounds row-lock timeout, rolls back and returns the pool to usable state', async () => {
    const blocker = repositories(),
      r = repositories({ APPLICATION_PG_LOCK_MS: '50' });
    const id = await owner();
    const held = gate(),
      release = gate();
    const first = blocker.transactions.run(async (tx) => {
      await blocker.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await Promise.race([held.promise, first]);
    try {
      await expect(complete(r, id)).rejects.toMatchObject({
        category: 'TIMEOUT',
        sqlState: '55P03',
      });
    } finally {
      release.open();
      await first;
    }
    expect((await complete(r, id)).data.xpEarned).toBe(50);
    expect(r.db.metrics()).toMatchObject({ waiting: 0 });
    expect(
      (
        await admin.query<Record<string, unknown>>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND state='idle in transaction'",
          [name],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it('enforces owner isolation and parameterizes exact malicious lesson IDs', async () => {
    const r = repositories();
    const a = await owner(),
      b = await owner(PROGRESS_OTHER);
    const lesson = progressLessons[3].id;
    expect((await complete(r, a, 73, 0, lesson)).data.lessonId).toBe(lesson);
    await reset(r, b);
    expect(
      await r.transactions.run((tx) => r.progresses.findByOwner(tx, b)),
    ).toEqual([]);
    expect(
      await r.transactions.run((tx) => r.progresses.findByOwner(tx, a)),
    ).toHaveLength(1);
    await r.transactions.run(async (tx) =>
      expect(await r.resets.findReceipt(tx, a, 'reset')).toBeNull(),
    );
    await expect(complete(r, "' OR 1=1--")).rejects.toMatchObject({
      code: 'AUTHENTICATED_USER_NOT_FOUND',
    });
    await expect(complete(r, 'eeeeeeeeeeeeeeeeeeeeeeee')).rejects.toMatchObject(
      { code: 'AUTHENTICATED_USER_NOT_FOUND' },
    );
    await expect(reset(r, a, 0, "'; DROP TABLE users--")).rejects.toMatchObject(
      { code: 'INVALID_OPERATION_ID' },
    );
    await expect(complete(r, a, 73, 0, '1garbage')).rejects.toMatchObject({
      code: 'LESSON_NOT_FOUND',
    });
  });
  it('rejects missing/invalid scores and epochs and owner-patch injection', async () => {
    const r = repositories();
    const id = await owner();
    for (const score of [NaN, Infinity, -1, 101, 12.5])
      await expect(complete(r, id, score)).rejects.toMatchObject({
        category: 'CHECK',
      });
    await expect(
      r.transactions.run((tx) =>
        r.progresses.complete(tx, id, {
          lessonId: 'one',
          score: 73,
          progressEpoch: undefined as unknown as number,
        }),
      ),
    ).rejects.toMatchObject({ code: 'MISSING_PROGRESS_EPOCH' });
    await expect(
      r.transactions.run((tx) =>
        r.progresses.complete(tx, id, {
          lessonId: 'one',
          score: 73,
          progressEpoch: 0,
          userId: PROGRESS_OTHER,
        } as never),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('rejects read-only, foreign and completed transaction handles', async () => {
    const r = repositories(),
      other = repositories();
    const id = await owner();
    let completed!: FoundationTx;
    await expect(
      r.transactions.run(
        (tx) =>
          r.progresses.complete(tx, id, {
            lessonId: 'one',
            score: 73,
            progressEpoch: 0,
          }),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      other.transactions.run((tx) => r.progresses.findByOwner(tx, id)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    await r.transactions.run((tx) => {
      completed = tx;
      return Promise.resolve();
    });
    await expect(r.progresses.findByOwner(completed, id)).rejects.toMatchObject(
      { category: 'TRANSACTION_USAGE' },
    );
    expect(() => createDisposableProgress(r.db)).toThrow(
      'APPLICATION_PG_DISABLED',
    );
  });
  it('rejects timeline mismatch, absent and explicit null provenance distinctly', async () => {
    const r = repositories();
    const id = await owner();
    await reset(r, id);
    await expect(
      r.transactions.run((tx) =>
        r.resets.recover(tx, id, 0, 'reset', {
          dataTimelineId: '22222222-2222-4222-8222-222222222222',
        }),
      ),
    ).rejects.toMatchObject({ code: 'SERVER_TIMELINE_CHANGED' });
    for (const missing of [true, false]) {
      const key = missing ? 'absent' : 'null';
      const meta = {
        v: 1,
        absent: missing ? ['dataTimelineId'] : [],
        null: missing ? [] : ['dataTimelineId'],
        bsonTypes: {},
        defaultProjection: [],
      };
      await admin.query<Record<string, unknown>>(
        'INSERT INTO lc_app.progress_resets(id,user_id,operation_id,expected_epoch,progress_epoch,data_timeline_id,legacy_meta) VALUES($1,$2,$3,0,1,NULL,$4)',
        [
          randomUUID().replaceAll('-', '').slice(0, 24),
          id,
          key,
          JSON.stringify(meta),
        ],
      );
      await expect(
        r.transactions.run((tx) => r.resets.recover(tx, id, 0, key, timeline)),
      ).rejects.toMatchObject({
        code: missing
          ? 'RECEIPT_TIMELINE_UNVERIFIED'
          : 'SERVER_TIMELINE_CHANGED',
      });
      const replay = r.transactions.run((tx) =>
        r.resets.recover(tx, id, 0, key, { ...timeline, legacyReceipts: true }),
      );
      if (missing)
        await expect(replay).resolves.toMatchObject({ progressEpoch: 1 });
      else
        await expect(replay).rejects.toMatchObject({
          code: 'SERVER_TIMELINE_CHANGED',
        });
    }
  });
  it('enforces FK, uniqueness, immutable resets and role restrictions with sanitized errors', async () => {
    const r = repositories();
    const id = await owner();
    await complete(r, id);
    await reset(r, id);
    const query = (sql: string, values: unknown[] = []) =>
      r.transactions.run((tx) => r.transactions.query(tx, sql, values));
    await expect(
      query(
        'UPDATE lc_app.progress_resets SET expected_epoch=expected_epoch WHERE user_id=$1',
        [id],
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      query('DELETE FROM lc_app.users WHERE id=$1', [id]),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      query(
        'INSERT INTO lc_app.progresses(id,user_id,lesson_id,score) VALUES($1,$2,$3,1)',
        [randomUUID().replaceAll('-', '').slice(0, 24), id, 'missing'],
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY', sqlState: '23503' });
    await expect(
      query(
        'INSERT INTO lc_app.progresses(id,user_id,lesson_id,score) VALUES($1,$2,$3,1)',
        [
          randomUUID().replaceAll('-', '').slice(0, 24),
          'eeeeeeeeeeeeeeeeeeeeeeee',
          'one',
        ],
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY' });
    await expect(
      query('SELECT * FROM lc_app.progress_audit_repairs'),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      query('UPDATE lc_app.lessons SET title=$1', ['attack']),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      query(
        'INSERT INTO lc_app.progress_resets(id,user_id,operation_id,expected_epoch,progress_epoch) VALUES($1,$2,$3,0,1)',
        [randomUUID().replaceAll('-', '').slice(0, 24), id, 'reset'],
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE' });
    try {
      await query('SELECT * FROM lc_app.progress_audit_repairs');
    } catch (error: unknown) {
      expect(String(error)).toBe(
        'ApplicationPgError: APPLICATION_PG_PERMISSION',
      );
      expect(Object.keys(error as object).sort()).toEqual([
        'category',
        'name',
        'sqlState',
      ]);
    }
  });
  it('rejects revision overflow before any mutation and preserves missing legacy defaults', async () => {
    const r = repositories();
    const id = await owner();
    await admin.query(
      'UPDATE lc_app.users SET progress_write_revision=$2 WHERE id=$1',
      [id, Number.MAX_SAFE_INTEGER],
    );
    await expect(complete(r, id)).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      await r.transactions.run((tx) => r.progresses.findByOwner(tx, id)),
    ).toEqual([]);
    await admin.query(
      `UPDATE lc_app.users SET progress_epoch=NULL,progress_write_revision=NULL,
      legacy_meta=$2 WHERE id=$1`,
      [
        id,
        JSON.stringify({
          v: 1,
          absent: ['progressEpoch', 'progressWriteRevision'],
          null: [],
          bsonTypes: {},
          defaultProjection: [],
        }),
      ],
    );
    await complete(r, id);
    await r.transactions.run(async (tx) =>
      expect(await r.users.findById(tx, id)).toMatchObject({
        progressEpoch: 0,
        progressWriteRevision: 1,
        totalXp: 50,
      }),
    );
  });
  it('a reset waiting behind an aborted completion observes no award or revision', async () => {
    const r = repositories();
    const id = await owner();
    const held = gate(),
      release = gate();
    const first = r.transactions.run(async (tx) => {
      await r.progresses.complete(tx, id, {
        lessonId: 'one',
        score: 73,
        progressEpoch: 0,
      });
      held.open();
      await release.promise;
      throw new ApplicationPgError('ABORTED');
    });
    const firstResult = first.catch((error: unknown) => error);
    await Promise.race([held.promise, first]);
    const second = reset(r, id).catch((error: unknown) => error);
    try {
      await waitForLock();
    } finally {
      release.open();
    }
    expect(await firstResult).toMatchObject({ category: 'ABORTED' });
    expect(await second).toMatchObject({ progressEpoch: 1 });
    await r.transactions.run(async (tx) => {
      expect(await r.users.findById(tx, id)).toMatchObject({
        totalXp: 0,
        progressEpoch: 1,
        progressWriteRevision: 0,
      });
      expect(await r.progresses.findByOwner(tx, id)).toEqual([]);
    });
  });
  it('swallowed SQL failure cannot commit a partial award', async () => {
    const r = repositories();
    const id = await owner();
    await expect(
      r.transactions.run(async (tx) => {
        await r.progresses.complete(tx, id, {
          lessonId: 'one',
          score: 73,
          progressEpoch: 0,
        });
        try {
          await r.transactions.query(
            tx,
            'INSERT INTO lc_app.progresses(id,user_id,lesson_id,score) VALUES($1,$2,$3,1)',
            [randomUUID().replaceAll('-', '').slice(0, 24), id, 'missing'],
          );
        } catch {
          /* intentional transaction-manager fault probe */
        }
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    await r.transactions.run(async (tx) => {
      expect(await r.users.findById(tx, id)).toMatchObject({
        totalXp: 0,
        progressWriteRevision: 0,
      });
      expect(await r.progresses.findByOwner(tx, id)).toEqual([]);
    });
  });
  it('rejects accessor payloads without invoking getters and invalid audit IDs', async () => {
    const r = repositories();
    const id = await owner();
    let invoked = false;
    const input = {
      get lessonId() {
        invoked = true;
        return 'one';
      },
      score: 73,
      progressEpoch: 0,
    };
    await expect(
      r.transactions.run((tx) => r.progresses.complete(tx, id, input)),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(invoked).toBe(false);
    const db = new ApplicationDatabase(config('audit'));
    pools.push(db);
    const reader = createDisposableProgressAuditReader(
      db,
      'synthetic-progress-audit-read-tests',
    );
    await expect(
      reader.transactions.run((tx) =>
        reader.repairs.findById(tx, id, "' OR true--"),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it.each([
    ['applied', corpus.audit],
    ['rolled-back', corpus.auditRolledBack],
  ] as const)(
    'persists actual synthetic Mongo %s audit evidence and reads it under audit identity',
    async (_status, raw) => {
      const meta = {
        v: 1,
        absent: Object.hasOwn(raw, 'rolledBackAt') ? [] : ['rolledBackAt'],
        null:
          raw.progressWriteRevision === null ? ['progressWriteRevision'] : [],
        bsonTypes: {},
        defaultProjection: [],
      };
      await admin.query<Record<string, unknown>>(
        `INSERT INTO lc_app.progress_audit_repairs(id,repair_type,user_id,status,audited_at_text,applied_at,progress_epoch,
      progress_write_revision,language_levels_absent,before_fingerprint,after_fingerprint,fields,before_state,after_state,legacy_meta,rolled_back_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          raw._id,
          raw.type,
          PROGRESS_OWNER,
          raw.status,
          encodePayloadText(raw.auditedAt as string),
          new Date(raw.appliedAt as string),
          raw.progressEpoch,
          raw.progressWriteRevision,
          raw.languageLevelsAbsent,
          raw.beforeFingerprint,
          raw.afterFingerprint,
          JSON.stringify(mapPayloadJson(raw.fields)),
          JSON.stringify(mapPayloadJson(raw.before)),
          JSON.stringify(mapPayloadJson(raw.after)),
          JSON.stringify(meta),
          raw.rolledBackAt ? new Date(raw.rolledBackAt as string) : null,
        ],
      );
      const db = new ApplicationDatabase(config('audit'));
      pools.push(db);
      const reader = createDisposableProgressAuditReader(
        db,
        'synthetic-progress-audit-read-tests',
      );
      await reader.transactions.run(
        async (tx) => {
          expect(
            JSON.parse(
              JSON.stringify(
                await reader.repairs.findById(
                  tx,
                  PROGRESS_OWNER,
                  raw._id as string,
                ),
              ),
            ) as unknown,
          ).toEqual(raw);
          expect(
            await reader.repairs.findById(
              tx,
              PROGRESS_OTHER,
              raw._id as string,
            ),
          ).toBeNull();
        },
        { readOnly: true },
      );
      await expect(
        reader.transactions.run((tx) =>
          reader.transactions.query(
            tx,
            'INSERT INTO lc_app.progress_audit_repairs SELECT * FROM lc_app.progress_audit_repairs WHERE false',
          ),
        ),
      ).rejects.toMatchObject({ category: 'PERMISSION' });
      // Even a trusted administrator cannot mutate the immutable evidence trigger.
      await expect(
        admin.query<Record<string, unknown>>(
          'UPDATE lc_app.progress_audit_repairs SET status=$1 WHERE id=$2',
          ['rolled-back', raw._id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    },
  );
});
