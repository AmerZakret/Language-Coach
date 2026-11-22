import { fork, type ChildProcess } from 'node:child_process';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  fixturePassword,
  provisionCoordinationBase,
} from './coordination-test-support';
import { applicationPgConfig } from './pg-config';
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';
import { convertSynthetic, rowsForImport } from './synthetic-converter';
import { importSynthetic } from './isolated-migration-import';
import { canonical, sourceBundle } from './rehearsal-contract';
import {
  rehearsalOwner,
  rehearsalPin,
  syntheticBson,
  syntheticDocuments,
} from './rehearsal-fixture.test-support';
import { createDisposableUsersLessons } from './users-lessons.repositories';
import { createDisposableCommunity } from './community.repositories';
import { mutationRequestHash } from './mutation-receipts.repository';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import type { Server } from 'node:http';
import { createInactiveContractProviders } from './inactive-contract-providers';
import { inactiveContractHttp } from './inactive-contract-http.test-support';

jest.setTimeout(60000);
describe('M6-A real Mongo artifact to isolated PostgreSQL rehearsal', () => {
  let f: Awaited<ReturnType<typeof provisionCoordinationBase>>,
    witnessDirectory: string;
  const artifact = readFileSync('/evidence/mongo-source.json', 'utf8');
  const plan = convertSynthetic(artifact, rehearsalPin);
  const options = () => ({
    confirmation: 'synthetic-m6-isolated-import' as const,
    witnessDirectory,
  });
  beforeEach(async () => {
    f = await provisionCoordinationBase();
    await f.appMigrator.end(); // fixture schema connection is not an import owner
    await f.appRoot.query(
      `REVOKE CONNECT ON DATABASE ${f.appName} FROM lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
    );
    mkdirSync('/evidence/m6-witnesses', { recursive: true });
    witnessDirectory = mkdtempSync('/evidence/m6-witnesses/run-');
  });
  afterEach(async () => {
    await f?.dispose();
  });
  const run = () => importSynthetic(f.appConfig('migrator'), plan, options());
  test('M6-D converted CLOSED target cannot be served by actual staging controllers without binding/adoption', async () => {
    expect((await run()).complete).toBe(true);
    await f.appRoot.query(
      `GRANT CONNECT ON DATABASE ${f.appName} TO lc_app_runtime,lc_app_operator`,
    );
    const key = randomBytes(64).toString('base64');
    const h = await inactiveContractHttp(
      createInactiveContractProviders(
        f.database(),
        f.authority(),
        key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: '11111111-1111-4111-8111-111111111111',
          generation: '1',
        },
        'm4b',
        f.database('operator'),
      ),
      key,
    );
    try {
      await request(h.app.getHttpServer() as Server)
        .get('/lessons')
        .expect(503);
    } finally {
      await h.app.close();
    }
    expect(
      (
        await f.appRoot.query<{ write_state: string }>(
          'SELECT write_state FROM lc_app.application_timeline_control',
        )
      ).rows[0].write_state,
    ).toBe('CLOSED');
  });
  async function empty() {
    for (const t of Object.keys(plan.tableCounts))
      expect(
        (
          await f.appRoot.query<{ n: string }>(
            `SELECT count(*)::text AS n FROM lc_app.${t}`,
          )
        ).rows[0].n,
      ).toBe('0');
  }
  test('imports all families, checksums, ownership, versions, null semantics, audit/control and likes', async () => {
    const r = await run();
    expect(r.complete).toBe(true);
    for (const [t, v] of Object.entries(r.tables)) {
      expect(v.count).toBe(plan.tableCounts[t]);
      expect(v.sha256).toBe(plan.tableDigests[t]);
    }
    expect(
      (
        await f.appRoot.query(
          'SELECT write_state,authority_revision_floor,last_intent_id FROM lc_app.application_timeline_control',
        )
      ).rows[0],
    ).toEqual({
      write_state: 'CLOSED',
      authority_revision_floor: '0',
      last_intent_id: null,
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT result IS NULL AS sql_null,result FROM lc_app.mutation_receipts ORDER BY id',
        )
      ).rows[0],
    ).toEqual({ sql_null: false, result: null });
    expect(
      (
        await f.appRoot.query(
          'SELECT user_id,ordinal FROM lc_app.community_likes ORDER BY ordinal',
        )
      ).rows,
    ).toEqual([
      { user_id: '222222222222222222222222', ordinal: '0' },
      { user_id: rehearsalOwner, ordinal: '1' },
    ]);
    // Independent field spot checks do not reuse the converter field map.
    expect(
      (
        await f.appRoot.query(
          'SELECT lesson_id,score,awarded_xp,progress_epoch FROM lc_app.progresses',
        )
      ).rows[0],
    ).toEqual({
      lesson_id: 'lesson-1',
      score: 95.5,
      awarded_xp: '20',
      progress_epoch: '1',
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT operation_id,expected_epoch,progress_epoch FROM lc_app.progress_resets',
        )
      ).rows[0],
    ).toEqual({
      operation_id: 'reset:one',
      expected_epoch: '0',
      progress_epoch: '1',
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT resource_id FROM lc_app.flashcard_operations',
        )
      ).rows[0],
    ).toEqual({ resource_id: '0000000000000000000003e7' });
    expect(
      (
        await f.appRoot.query(
          'SELECT history FROM lc_app.flashcards ORDER BY id LIMIT 1',
        )
      ).rows[0],
    ).toEqual({
      history: [
        {
          _id: '00000000000000000000001f',
          date: '2025-01-02T03:04:05.123Z',
          score: 4,
        },
        { _id: null, date: null, score: null },
        null,
      ],
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT user_id,revision,document_version FROM lc_app.chat_barriers',
        )
      ).rows[0],
    ).toEqual({
      user_id: rehearsalOwner,
      revision: '7',
      document_version: '3',
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT role FROM lc_app.chat_messages ORDER BY created_at,id',
        )
      ).rows,
    ).toEqual([{ role: 'user' }, { role: 'assistant' }]);
    expect(
      (
        await f.appRoot.query(
          'SELECT repair_type,status,fields,before_state,after_state FROM lc_app.progress_audit_repairs',
        )
      ).rows[0],
    ).toEqual({
      repair_type: 'derived-level-repair',
      status: 'applied',
      fields: ['level'],
      before_state: { level: 'Wrong' },
      after_state: { level: 'Beginner' },
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT action,result_version,result_state FROM lc_app.application_timeline_events ORDER BY result_version',
        )
      ).rows,
    ).toEqual([
      { action: 'initialize', result_version: '0', result_state: 'OPEN' },
      { action: 'close', result_version: '1', result_state: 'CLOSED' },
    ]);
    writeFileSync(
      '/evidence/reconciliation-' +
        f.appConfig('migrator').identity!.databaseInstanceId +
        '.json',
      JSON.stringify(
        {
          ...r,
          sourceCounts: plan.counts,
          targetQuarantined: true,
          installAuthorized: false,
        },
        null,
        2,
      ),
      { flag: 'wx' },
    );
  });
  test('repeated execution has identical data and witness without inserting replay duplicates', async () => {
    const a = await run(),
      b = await run();
    expect(canonical(b)).toBe(canonical(a));
    expect(
      existsSync(
        join(
          witnessDirectory,
          f.appConfig('migrator').identity!.databaseInstanceId + '.json',
        ),
      ),
    ).toBe(true);
  });
  test('M3 repository reads migrated data with existing defaults and exact public identity', async () => {
    await run();
    // Only this test grants read access after import. No provider or OPEN occurs.
    await f.appRoot.query(
      `GRANT CONNECT ON DATABASE ${f.appName} TO lc_app_runtime`,
    );
    const repo = createDisposableUsersLessons(
      f.database(),
      'synthetic-users-lessons-tests',
    );
    const record = await repo.transactions.run(
      (tx) => repo.users.findById(tx, rehearsalOwner),
      { readOnly: true },
    );
    expect(record?._id).toBe(rehearsalOwner);
    expect(record?.name).toBe('İpek\0\\😀e\u0301');
    expect(record?.createdAt?.toISOString()).toBe('2025-01-02T03:04:05.123Z');
  });
  test('mid-import exception rolls back all rows and retry completes', async () => {
    await expect(
      importSynthetic(f.appConfig('migrator'), plan, {
        ...options(),
        phase: (phase) => {
          if (phase === 'inserted') throw new Error('synthetic interruption');
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow('IMPORT_REJECTED');
    await empty();
    expect((await run()).complete).toBe(true);
  });
  test('converted completed receipt replays through M3 with principal, timeline and hash isolation', async () => {
    const docs = syntheticDocuments(),
      id = '0000000000000000000003e7';
    docs.mutationreceipts[0].requestHash = mutationRequestHash({
      id,
      expectedRevision: 1,
    });
    const converted = convertSynthetic(
      sourceBundle(syntheticBson(docs), rehearsalPin),
      rehearsalPin,
    );
    await importSynthetic(f.appConfig('migrator'), converted, options());
    await f.appRoot.query(
      `GRANT CONNECT ON DATABASE ${f.appName} TO lc_app_runtime`,
    );
    const r = createDisposableCommunity(
      f.database(),
      'synthetic-community-tests',
    );
    const replay = (
      owner = rehearsalOwner,
      timeline = rehearsalPin.timelineId,
      expectedRevision = 1,
    ) =>
      r.transactions.run((tx) =>
        r.community.mutate(
          tx,
          owner,
          { type: 'community-delete', id, expectedRevision },
          { operationId: 'post:deleted', dataTimelineId: timeline },
        ),
      );
    expect(await replay()).toBeNull();
    expect(await replay()).toBeNull();
    await expect(
      replay(rehearsalOwner, rehearsalPin.timelineId, 2),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(
      replay(rehearsalOwner, '44444444-4444-4444-8444-444444444444'),
    ).rejects.toMatchObject({ code: 'SERVER_TIMELINE_CHANGED' });
    await expect(replay('222222222222222222222222')).rejects.toMatchObject({
      code: 'COMMUNITY_POST_NOT_FOUND',
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT count(*)::text AS n FROM lc_app.mutation_receipts',
        )
      ).rows,
    ).toEqual([{ n: '2' }]);
  });
  test('actual child crash before COMMIT leaves no partial data; restart completes', async () => {
    let worker: ChildProcess | undefined;
    try {
      worker = fork(
        resolve(__dirname, 'rehearsal-crash-worker.test-support.ts'),
        [],
        {
          execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          env: {
            ...process.env,
            TS_NODE_PROJECT: '/workspace/lingua_ai_backend/tsconfig.json',
          },
        },
      );
      const reached = Promise.race([
        once(worker, 'message'),
        once(worker, 'exit').then(() => {
          throw new Error('WORKER_EXIT_BEFORE_BOUNDARY');
        }),
      ]);
      worker.send({
        env: {
          APPLICATION_PG_MODE: 'foundation-test',
          APPLICATION_PG_DISPOSABLE: 'true',
          APPLICATION_DATABASE_URL: f.appConfig('migrator').connectionString,
          APPLICATION_PG_ENVIRONMENT:
            f.appConfig('migrator').identity!.environment,
          APPLICATION_PG_STORAGE_IDENTITY:
            f.appConfig('migrator').identity!.storageIdentity,
          APPLICATION_PG_INSTANCE_ID:
            f.appConfig('migrator').identity!.databaseInstanceId,
        },
        artifact,
        pin: rehearsalPin,
        witnessDirectory,
      });
      expect((await reached)[0]).toEqual({ phase: 'before-commit' });
      const exited = once(worker, 'exit');
      worker.kill('SIGKILL');
      await exited;
      await waitForDatabase(
        async () =>
          !(
            await f.appRoot.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='lc-synthetic-m6-import'",
            )
          ).rowCount,
      );
      await empty();
      expect((await run()).complete).toBe(true);
    } finally {
      if (worker && worker.exitCode === null && worker.signalCode === null)
        worker.kill('SIGKILL');
    }
  });
  test('real COMMIT succeeds but reply is lost: returns UNKNOWN, fresh retry reconciles', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      await expect(
        importSynthetic(f.appConfig('migrator', port), plan, {
          ...options(),
          phase: (phase) => {
            if (phase === 'before-commit') proxy.arm();
            return Promise.resolve();
          },
        }),
      ).rejects.toThrow('UNKNOWN_IMPORT_COMMIT');
      await proxy.reached;
      expect((await run()).complete).toBe(true);
    } finally {
      await proxy.close();
    }
  });
  test('concurrent importer fails closed while first importer owns the migration lock', async () => {
    let resume!: () => void, arrived!: () => void;
    const reached = new Promise<void>((r) => {
        arrived = r;
      }),
      paused = new Promise<void>((r) => {
        resume = r;
      });
    const first = importSynthetic(f.appConfig('migrator'), plan, {
      ...options(),
      phase: async (phase) => {
        if (phase === 'before-commit') {
          arrived();
          await paused;
        }
      },
    });
    try {
      await Promise.race([
        reached,
        first.then(() => {
          throw new Error('IMPORT_DID_NOT_PAUSE');
        }),
      ]);
      await expect(run()).rejects.toThrow('IMPORT_BUSY');
    } finally {
      resume();
    }
    expect((await first).complete).toBe(true);
  });
  test('preexisting partial destination is rejected without overwrite or apparent success', async () => {
    await f.appRoot.query(
      "INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,'Partial','partial@example.invalid','synthetic')",
      [rehearsalOwner],
    );
    await expect(run()).rejects.toThrow('RECONCILIATION');
    expect(
      (await f.appRoot.query<{ name: string }>('SELECT name FROM lc_app.users'))
        .rows[0].name,
    ).toBe('Partial');
  });
  test('all unsupported records block import, including otherwise valid domains', async () => {
    const d = syntheticDocuments();
    d.users[0].bad = true;
    await expect(
      importSynthetic(
        f.appConfig('migrator'),
        convertSynthetic(
          sourceBundle(syntheticBson(d), rehearsalPin),
          rehearsalPin,
        ),
        options(),
      ),
    ).rejects.toThrow('QUARANTINE');
    await empty();
  });
  test('active runtime CONNECT privilege blocks import before any insertion', async () => {
    await f.appRoot.query(
      `GRANT CONNECT ON DATABASE ${f.appName} TO lc_app_runtime`,
    );
    await expect(run()).rejects.toThrow('TARGET_NOT_ISOLATED');
    await empty();
  });
  test('a preexisting runtime session remains a blocker after its CONNECT grant is revoked', async () => {
    await f.appRoot.query(
      `GRANT CONNECT ON DATABASE ${f.appName} TO lc_app_runtime`,
    );
    await f.appClient('runtime');
    await f.appRoot.query(
      `REVOKE CONNECT ON DATABASE ${f.appName} FROM lc_app_runtime`,
    );
    await expect(run()).rejects.toThrow('TARGET_NOT_ISOLATED');
    await empty();
  });
  test('wrong schema and runtime credentials are refused before import', async () => {
    await expect(
      importSynthetic(f.appConfig('runtime'), plan, options()),
    ).rejects.toThrow('IMPORT_CONFIGURATION');
    await f.appRoot.query(
      'ALTER TABLE lc_app.users ADD COLUMN unreviewed text',
    );
    await expect(run()).rejects.toThrow('IMPORT_REJECTED');
    await empty();
  });
  test('insufficient migrator CONNECT permission refuses import without changing the candidate', async () => {
    await f.appRoot.query(
      `REVOKE CONNECT ON DATABASE ${f.appName} FROM lc_app_migrator`,
    );
    await expect(run()).rejects.toThrow('IMPORT_REJECTED_PERMISSION');
    await empty();
  });
  test('rollback retains exclusive intent and refuses a conflicting replacement', async () => {
    await expect(
      importSynthetic(f.appConfig('migrator'), plan, {
        ...options(),
        phase: (phase) => {
          if (phase === 'inserted')
            return Promise.reject(new Error('fixture stopped'));
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow('IMPORT_REJECTED');
    await empty();
    const changed = syntheticDocuments();
    changed.users[0].name = 'different before commit';
    const conflict = convertSynthetic(
      sourceBundle(syntheticBson(changed), rehearsalPin),
      rehearsalPin,
    );
    await expect(
      importSynthetic(f.appConfig('migrator'), conflict, options()),
    ).rejects.toThrow('WITNESS_CONFLICT');
    expect((await run()).complete).toBe(true);
  });
  test('a pending commit with no marker stays unknown and does not reinsert', async () => {
    await expect(
      importSynthetic(f.appConfig('migrator'), plan, {
        ...options(),
        phase: (phase) =>
          phase === 'commit-pending'
            ? Promise.reject(new Error('fixture stopped at commit-pending'))
            : Promise.resolve(),
      }),
    ).rejects.toThrow('UNKNOWN_IMPORT_COMMIT');
    await empty();
    await expect(run()).rejects.toThrow('UNKNOWN_IMPORT_COMMIT');
    await empty();
  });
  test('a locally committed import can resume publication after losing the coordinator', async () => {
    await expect(
      importSynthetic(f.appConfig('migrator'), plan, {
        ...options(),
        phase: (phase) =>
          phase === 'commit-observed'
            ? Promise.reject(new Error('fixture stopped at commit-observed'))
            : Promise.resolve(),
      }),
    ).rejects.toThrow('UNKNOWN_IMPORT_COMMIT');
    expect(await run()).toMatchObject({
      complete: true,
      installAuthorized: false,
      importBindingAuthorized: false,
      deletionAuthorized: false,
    });
  });
  test('matching preexisting rows without import provenance cannot become a successful replay', async () => {
    for (const row of rowsForImport(plan)) {
      const columns = Object.keys(row.values);
      await f.appRoot.query(
        `INSERT INTO lc_app.${row.table} (${columns.join(',')}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')})`,
        columns.map((column) => row.values[column]),
      );
    }
    await expect(run()).rejects.toThrow('UNPROVEN_IMPORT');
    expect((await f.appRoot.query('SELECT 1 FROM lc_app.users')).rowCount).toBe(
      plan.tableCounts.users,
    );
  });
  test('different artifact cannot reuse an acknowledged witness or replay identity', async () => {
    await run();
    const d = syntheticDocuments();
    d.users[0].name = 'changed';
    await expect(
      importSynthetic(
        f.appConfig('migrator'),
        convertSynthetic(
          sourceBundle(syntheticBson(d), rehearsalPin),
          rehearsalPin,
        ),
        options(),
      ),
    ).rejects.toThrow('WITNESS_CONFLICT');
  });
  test('SELF-REVIEW: SQL NULL cannot masquerade as a completed JSON null receipt during reconciliation', async () => {
    const rows = rowsForImport(plan);
    for (const r of rows) {
      if (r.table === 'mutation_receipts' && r.values.result === 'null')
        r.values.result = null;
      const cols = Object.keys(r.values);
      await f.appRoot.query(
        `INSERT INTO lc_app.${r.table} (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`,
        cols.map((k) => r.values[k]),
      );
    }
    await expect(run()).rejects.toThrow('RECONCILIATION');
  });
  test('native JSON numeric changes cannot round into a matching JS digest', async () => {
    const docs = syntheticDocuments();
    (docs.flashcards[0].history as Record<string, unknown>[])[0].score =
      9007199254740992;
    const input = convertSynthetic(
      sourceBundle(syntheticBson(docs), rehearsalPin),
      rehearsalPin,
    );
    const importCard = () =>
      importSynthetic(f.appConfig('migrator'), input, options());
    await importCard();
    await f.appRoot.query(
      "UPDATE lc_app.flashcards SET history=jsonb_set(history,'{0,score}','9007199254740993'::jsonb) WHERE history IS NOT NULL",
    );
    await expect(importCard()).rejects.toThrow('RECONCILIATION');
  });
  test('older physical candidate clone with retained witness is detected, never reimported', async () => {
    const oldName = 'lc_app_test_' + randomUUID().replaceAll('-', '');
    // CREATE DATABASE TEMPLATE copies the empty pre-import physical candidate.
    // No existing DB is overwritten, dropped, restored or disconnected.
    const oldConfig = f.appConfig('migrator');
    await f.dispose(); // release our own source-template sessions, never terminate others
    const admin = new Client({
      host: 'app-postgres',
      user: 'lc_app_bootstrap',
      password: fixturePassword('admin'),
      database: 'lc_app_m3a',
    });
    const url = new URL(oldConfig.connectionString!);
    url.pathname = '/' + oldName;
    try {
      await admin.connect();
      await admin.query(
        `CREATE DATABASE ${oldName} TEMPLATE ${f.appName} OWNER lc_app_owner`,
      );
      await admin.query(
        `REVOKE ALL ON DATABASE ${oldName} FROM PUBLIC,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
      );
      await admin.query(
        `GRANT CONNECT ON DATABASE ${oldName} TO lc_app_migrator`,
      );
      const marker = JSON.stringify({
        purpose: 'language-coach-application-foundation',
        database: oldName,
        ...oldConfig.identity,
      });
      await admin.query(`COMMENT ON DATABASE ${oldName} IS '${marker}'`);
      expect((await run()).complete).toBe(true); // acknowledge newer original
      const restored = applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_DATABASE_URL: url.toString(),
        APPLICATION_PG_ENVIRONMENT: oldConfig.identity!.environment,
        APPLICATION_PG_STORAGE_IDENTITY: oldConfig.identity!.storageIdentity,
        APPLICATION_PG_INSTANCE_ID: oldConfig.identity!.databaseInstanceId,
      });
      await expect(importSynthetic(restored, plan, options())).rejects.toThrow(
        'ROLLBACK_DETECTED',
      );
    } finally {
      await admin.end();
    }
  });
});
