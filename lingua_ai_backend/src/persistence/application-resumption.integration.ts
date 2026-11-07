import { randomUUID } from 'node:crypto';
import { createResumeFixture } from './resume-test-support';
import { M4B_OWNER, M4B_OTHER } from './coordination-test-support';
import { captureResumePlan } from './resume-contract';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import {
  CommitBoundaryProxy,
  startCoordinationWorker,
  stopCoordinationWorker,
  waitForDatabase,
} from './coordination-fault.test-support';
import { createIsolatedResetRecovery } from './isolated-reset-recovery';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import {
  migrateIsolatedResume,
  loadResumeMigration,
} from './resume-migrations';
import { verifyCoordinationSchema } from './coordination-migrations';
jest.setTimeout(60000);
describe('M4-C real independent PostgreSQL OPEN/recovery', () => {
  let f: Awaited<ReturnType<typeof createResumeFixture>>;
  const user = async () =>
    (
      await f.appRoot.query<{ name: string; progress_epoch: string }>(
        'SELECT * FROM lc_app.users WHERE id=$1',
        [M4B_OWNER],
      )
    ).rows[0];
  const control = async () =>
    (
      await f.appRoot.query<{ write_state: string; fence_version: string }>(
        'SELECT * FROM lc_app.application_timeline_control',
      )
    ).rows[0];
  beforeEach(async () => {
    f = await createResumeFixture();
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('authority opens last; matching monotonic steps and immutable evidence replay', async () => {
    const p = await f.resume.plan();
    expect((await f.resume.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.resume.begin(p);
    expect((await f.reader.snapshot()).mode).toBe('CLOSED');
    expect((await f.resume.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.resume.apply(p);
    expect((await f.reader.snapshot()).mode).toBe('CLOSED');
    await expect(
      f.repositories.transactions.admit(M4B_OWNER),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    await f.resume.record(p, 2);
    await f.resume.record(p, 2);
    await f.resume.record(p, 3);
    await f.resume.complete(p);
    expect((await f.resume.open(p)).phase).toBe('COMPLETE');
    expect((await f.resume.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
    expect(
      (
        await f.authorityRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM timeline_authority.coordination_steps WHERE intent_id=$1',
          [p.intentId],
        )
      ).rows[0].n,
    ).toBe(4);
    await expect(
      f.authorityRoot.query(
        'DELETE FROM timeline_authority.resume_adoptions WHERE intent_id=$1',
        [p.intentId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      f.appRoot.query(
        'UPDATE lc_app.resume_adoptions SET inventory_sha256=$1',
        ['a'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
  test('business writes after adoption preserve completed replay and principal isolation', async () => {
    const p = await f.resume.plan();
    await f.resume.open(p);
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await r.transactions.run(a, async (tx) => {
      await r.profile(tx, { name: "synthetic '); DROP TABLE users; --" });
      await r.complete(tx, {
        lessonId: 'fixture-en-one',
        score: 80,
        progressEpoch: 0,
      });
    });
    expect((await f.resume.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
    await f.resume.open(p);
    const b = await r.transactions.admit(M4B_OTHER);
    expect((await r.transactions.run(b, (tx) => r.me(tx)))?.name).toBe('Two');
  });
  test('old admissions fail after same-generation CLOSE/OPEN; fresh admissions succeed', async () => {
    await f.resume.open(await f.resume.plan());
    const a = await f.repositories.transactions.admit(M4B_OWNER);
    await f.coordinator.close(await f.plan());
    const p = await f.resume.plan();
    await f.resume.open(p);
    await expect(
      f.repositories.transactions.run(a, (tx) =>
        f.repositories.profile(tx, { name: 'late' }),
      ),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    const fresh = await f.repositories.transactions.admit(M4B_OWNER);
    await f.repositories.transactions.run(fresh, (tx) =>
      f.repositories.profile(tx, { name: 'fresh' }),
    );
  });
  test('duplicate OPEN concurrent delivery resolves once; conflicting identity/owner rejected', async () => {
    const p = await f.resume.plan();
    const begins = await Promise.all([f.resume.begin(p), f.resume.begin(p)]);
    expect(begins.map((i) => i.phase)).toEqual(['PREPARED', 'PREPARED']);
    await expect(
      f.resume.begin(captureResumePlan({ ...p, coordinatorId: randomUUID() })),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    await expect(
      f.resume.begin(captureResumePlan({ ...p, intentId: randomUUID() })),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    await f.resume.open(p);
  });
  test('missing/malformed metadata, revision/generation and unauthorized SQL fail closed', async () => {
    const p = await f.resume.plan();
    for (const change of [
      { generation: '2' },
      { expectedRevision: '999' },
      { authoritySchemaSha256: 'a'.repeat(64) },
    ])
      await expect(
        f.resume.begin(captureResumePlan({ ...p, ...change })),
      ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    expect(() => captureResumePlan({ ...p, kind: "OPEN';--" })).toThrow();
    const runtime = await f.appClient();
    await expect(
      runtime.query('SELECT lc_app.m4c_apply_open($1)', [JSON.stringify(p)]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(f.resume.apply(p)).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
    });
    expect((await f.resume.recover({} as never)).outcome).toBe(
      'VERIFIED_REJECTED_ABORTED',
    );
  });
  test('pending CLOSE blocks OPEN and superseded OPEN is not current committed recovery', async () => {
    const p = await f.resume.plan();
    await f.resume.open(p);
    const close = await f.plan();
    await f.coordinator.begin(close);
    await expect(f.resume.plan()).rejects.toBeDefined();
    await expect(f.resume.open(p)).rejects.toMatchObject({
      code: 'COORDINATION_CONFLICT',
    });
    expect((await f.resume.recover(p)).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
    await f.coordinator.close(close);
  });
  test.each(['begin', 'application', 'complete'])(
    'lost %s COMMIT acknowledgment recovers only from durable DB evidence',
    async (boundary) => {
      const p = await f.resume.plan(),
        proxy = new CommitBoundaryProxy(
          boundary === 'application' ? 'app-postgres' : 'authority-postgres',
          'drop-after-commit',
        );
      const port = await proxy.listen();
      const c = new IsolatedResumeCoordinator(
        boundary === 'application' ? f.operator : f.authority('operator', port),
        f.database('operator', boundary === 'application' ? port : undefined),
        'synthetic-m4c-resume-tests',
      );
      try {
        if (boundary !== 'begin') await f.resume.begin(p);
        if (boundary === 'complete') {
          await f.resume.apply(p);
          await f.resume.record(p, 2);
          await f.resume.record(p, 3);
        }
        proxy.arm();
        await expect(
          boundary === 'begin'
            ? c.begin(p)
            : boundary === 'application'
              ? c.apply(p)
              : c.complete(p),
        ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
        await proxy.reached;
        const d = await f.resume.recover(p);
        expect(d.outcome).toBe(
          boundary === 'complete' ? 'VERIFIED_COMMITTED' : 'PENDING_RECOVERY',
        );
        await f.resume.open(p);
        expect((await f.resume.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
      } finally {
        await proxy.close();
      }
    },
  );
  test('inventory contradiction blocks pending adoption without discarding intent', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    await f.appRoot.query(
      "UPDATE lc_app.users SET name='tampered' WHERE id=$1",
      [M4B_OWNER],
    );
    await expect(f.resume.apply(p)).rejects.toMatchObject({
      code: 'INCONSISTENT_EVIDENCE',
    });
    expect((await f.resume.recover(p)).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
    expect((await f.resume.inspect(p))?.phase).toBe('PREPARED');
  });
  test('no-effects planner reports no storage proof and reference obligations block OPEN', async () => {
    expect(await f.operator.effectsPlan()).toMatchObject({
      storageVerified: false,
      deletionAuthorized: false,
      activeEffects: 0,
    });
    await f.appRoot.query(
      "INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url) VALUES('444444444444444444444444',$1,'One','en','fixture','synthetic-object')",
      [M4B_OWNER],
    );
    await expect(f.resume.plan()).rejects.toMatchObject({
      code: 'EFFECTS_RECONCILIATION_REQUIRED',
    });
  });
  test.each([
    'BEFORE_BEGIN',
    'PREPARED',
    'APP_APPLIED',
    'APP_COMMITTED',
    'VERIFIED',
    'COMPLETE',
  ])(
    'SIGKILL at durable %s; new instance resumes the exact intent',
    async (phase) => {
      const p = await f.resume.plan(),
        w = startCoordinationWorker(
          {
            appName: f.appName,
            authorityName: f.authorityName,
            appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
            action: 'crash-phase',
            phase,
            plan: p,
          },
          'resume',
        );
      try {
        await w.wait('PHASE_PERSISTED');
        await stopCoordinationWorker(w.child);
        const c = new IsolatedResumeCoordinator(
          f.authority('operator'),
          f.database('operator'),
          'synthetic-m4c-resume-tests',
        );
        expect((await c.recover(p)).outcome).toBe(
          phase === 'COMPLETE' ? 'VERIFIED_COMMITTED' : 'PENDING_RECOVERY',
        );
        await c.open(p);
        expect((await c.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
      } finally {
        await stopCoordinationWorker(w.child);
      }
    },
  );
  test('separate process admission before CLOSE is rejected after OPEN, without effects', async () => {
    await f.resume.open(await f.resume.plan());
    const w = startCoordinationWorker(
      {
        appName: f.appName,
        authorityName: f.authorityName,
        appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
        action: 'late-writer',
        owner: M4B_OWNER,
        name: 'stale-process',
      },
      'resume',
    );
    try {
      await w.wait('ADMITTED');
      await f.coordinator.close(await f.plan());
      await f.resume.open(await f.resume.plan());
      w.child.send({ event: 'GO' });
      const result = await w.wait('ERROR');
      expect(result.code).toBe('AUTHORITY_CLOSED');
      expect(
        (
          await f.appRoot.query<{ name: string }>(
            'SELECT name FROM lc_app.users WHERE id=$1',
            [M4B_OWNER],
          )
        ).rows[0].name,
      ).toBe('One');
    } finally {
      await stopCoordinationWorker(w.child);
    }
  });
  test('separate in-flight writer holds A0; CLOSE waits and writer rolls back when authority closes', async () => {
    await f.resume.open(await f.resume.plan());
    const w = startCoordinationWorker(
      {
        appName: f.appName,
        authorityName: f.authorityName,
        appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
        action: 'writer',
        owner: M4B_OWNER,
        name: 'in-flight',
      },
      'resume',
    );
    try {
      await w.wait('HELD');
      const p = await f.plan();
      await f.coordinator.begin(p);
      const apply = f.coordinator.apply(p);
      const result = apply.then(
        () => null,
        (e: unknown) => e,
      );
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%m4b_apply_close%'",
            )
          ).rows[0].n > 0,
      );
      w.child.send({ event: 'GO' });
      expect((await w.wait('ERROR')).code).toBe('AUTHORITY_CLOSED');
      expect(await result).toBeNull();
      await f.coordinator.close(p);
      await f.resume.open(await f.resume.plan());
    } finally {
      await stopCoordinationWorker(w.child);
    }
  });
  test('two instances serialize writes; reset receipt remains historical recovery evidence across CLOSE', async () => {
    await f.resume.open(await f.resume.plan());
    const r = f.repositories,
      other = createIsolatedWriteRepositories(
        f.database(),
        f.authority(),
        'synthetic-m4b-tests',
        'm4c-resume',
      );
    const a = await r.transactions.admit(M4B_OWNER),
      b = await other.transactions.admit(M4B_OTHER);
    await Promise.all([
      r.transactions.run(a, (tx) => r.profile(tx, { name: 'instance-one' })),
      other.transactions.run(b, (tx) =>
        other.profile(tx, { name: 'instance-two' }),
      ),
    ]);
    await r.transactions.run(a, (tx) => r.reset(tx, 0, 'm4c-reset-0001'));
    await f.coordinator.close(await f.plan());
    const recovery = createIsolatedResetRecovery(
      f.database(),
      M4B_OWNER,
      f.source.dataTimelineId,
      'synthetic-m4c-resume-tests',
    );
    expect((await recovery.inspect(0, 'm4c-reset-0001')).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
    expect((await recovery.inspect(1, 'm4c-reset-0001')).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
    expect(
      (
        await createIsolatedResetRecovery(
          f.database(),
          M4B_OTHER,
          f.source.dataTimelineId,
          'synthetic-m4c-resume-tests',
        ).inspect(0, 'm4c-reset-0001')
      ).outcome,
    ).toBe('PENDING_RECOVERY');
    expect((await recovery.inspect(0, "bad';--")).outcome).toBe(
      'VERIFIED_REJECTED_ABORTED',
    );
  });
  test('lost WriteTx reset commit acknowledgment is recovered from the immutable owner/key receipt', async () => {
    await f.resume.open(await f.resume.plan());
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      const r = createIsolatedWriteRepositories(
          f.database('runtime', port),
          f.reader,
          'synthetic-m4b-tests',
          'm4c-resume',
        ),
        a = await r.transactions.admit(M4B_OWNER);
      proxy.arm();
      await expect(
        r.transactions.run(a, (tx) => r.reset(tx, 0, 'm4c-unknown-reset')),
      ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
      await proxy.reached;
      const recovery = createIsolatedResetRecovery(
        f.database(),
        M4B_OWNER,
        f.source.dataTimelineId,
        'synthetic-m4c-resume-tests',
      );
      expect((await recovery.inspect(0, 'm4c-unknown-reset')).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      await f.repositories.transactions.run(
        await f.repositories.transactions.admit(M4B_OWNER),
        (tx) => f.repositories.reset(tx, 0, 'm4c-unknown-reset'),
      );
      expect(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM lc_app.progress_resets',
          )
        ).rows[0].n,
      ).toBe(1);
    } finally {
      await proxy.close();
    }
  });
  test('pending app write errors roll back; lock timeout is bounded and retry is explicit', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    await f.appRoot.query('BEGIN');
    await f.appRoot.query<{ write_state: string; fence_version: string }>(
      'SELECT * FROM lc_app.application_timeline_control FOR UPDATE',
    );
    try {
      await expect(f.resume.apply(p)).rejects.toMatchObject({
        category: 'TIMEOUT',
      });
      expect((await f.resume.inspect(p))?.phase).toBe('PREPARED');
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    await f.resume.open(p);
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, async (tx) => {
        await r.profile(tx, { name: 'rollback' });
        throw Error('synthetic');
      }),
    ).rejects.toBeDefined();
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  test('SELF-REVIEW regression: direct SQL JSON null kind cannot persist authorization or open app', async () => {
    const p = { ...(await f.resume.plan()), kind: null };
    const op = await f.authorityClient('operator');
    await expect(
      op.query('SELECT timeline_authority.begin_resume($1::jsonb)', [
        JSON.stringify(p),
      ]),
    ).rejects.toMatchObject({ code: 'P0001' });
    const app = await f.appClient('operator');
    await expect(
      app.query('SELECT lc_app.m4c_apply_open($1::jsonb)', [JSON.stringify(p)]),
    ).rejects.toMatchObject({ code: 'P0001' });
  });
  test('SELF-REVIEW regression: valid legacy OPEN control cannot substitute for current adoption', async () => {
    await f.resume.open(await f.resume.plan());
    const old = (
      await f.appRoot.query<{ event_id: string; intent_id: string }>(
        "SELECT * FROM lc_app.application_timeline_events WHERE action='initialize'",
      )
    ).rows[0];
    await f.appRoot.query(
      "UPDATE lc_app.application_timeline_control SET write_state='OPEN',control_version=0,last_event_id=$1,last_intent_id=$2,authority_revision_floor=2",
      [old.event_id, old.intent_id],
    );
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, (tx) => r.profile(tx, { name: 'old-open-bypass' })),
    ).rejects.toMatchObject({ code: 'INCONSISTENT_EVIDENCE' });
    expect((await user()).name).toBe('One');
  });
  test('sealed successors require explicit profiles and preserve predecessor histories', async () => {
    const app = await f.appClient('runtime'),
      auth = await f.authorityClient('reader');
    await expect(
      verifyCoordinationSchema(app, 'application', f.appConfig()),
    ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
    await expect(
      verifyCoordinationSchema(auth, 'authority', f.authorityConfig()),
    ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
    await expect(
      migrateIsolatedResume(
        f.appMigrator,
        'application',
        f.appConfig('migrator'),
      ),
    ).rejects.toMatchObject({ category: 'DISABLED' });
    await migrateIsolatedResume(
      f.appMigrator,
      'application',
      f.appConfig('migrator'),
      'synthetic-m4c-resume-tests',
    );
    await migrateIsolatedResume(
      f.authorityRoot,
      'authority',
      f.authorityConfig(),
      'synthetic-m4c-resume-tests',
    );
    expect(
      loadResumeMigration('application').manifest.predecessorSha256,
    ).toMatch(/^[a-f0-9]{64}$/);
  });
  test('current adoption metadata is mandatory at the SQL fence; legacy entry point revoked', async () => {
    const p = await f.resume.plan();
    await f.resume.open(p);
    const s = await f.reader.snapshot(),
      runtime = await f.appClient();
    const m = {
      dataTimelineId: s.timeline_id,
      authorityGeneration: s.generation,
      authorityRevision: s.revision,
      controlVersion: s.resume_admission!.controlVersion,
      storageIdentity: s.application_storage_identity,
      databaseInstanceId: s.application_database_instance_id,
    };
    for (const token of [
      null,
      {},
      { ...s.resume_admission, requestSha256: 'a'.repeat(64) },
      { ...s.resume_admission, intentId: randomUUID() },
      { ...s.resume_admission, controlVersion: '0' },
    ])
      await expect(
        runtime.query(
          'SELECT lc_app.m4c_touch_fence($1::jsonb,$2,$3,$4::jsonb)',
          [
            JSON.stringify(m),
            s.environment,
            s.storage_identity,
            JSON.stringify(token),
          ],
        ),
      ).rejects.toMatchObject({ code: 'P0001' });
    await expect(
      runtime.query('SELECT lc_app.m4b_touch_fence($1::jsonb,$2,$3)', [
        JSON.stringify(m),
        s.environment,
        s.storage_identity,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    expect((await control()).fence_version).toBe('0');
    const reader = await f.authorityClient('reader');
    await expect(
      reader.query(
        'SELECT timeline_authority.begin_file_effect($1,$2,$3,$4,$5,$6)',
        [
          s.environment,
          s.storage_identity,
          s.timeline_id,
          s.revision,
          randomUUID(),
          'readiness-probe',
        ],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
  test('CLOSE recovery distinguishes absent, prepared, applied and completed evidence', async () => {
    await f.resume.open(await f.resume.plan());
    const p = await f.plan();
    expect((await f.coordinator.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.coordinator.begin(p);
    expect((await f.coordinator.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.coordinator.apply(p);
    expect((await f.coordinator.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.coordinator.close(p);
    expect((await f.coordinator.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
    await f.resume.open(await f.resume.plan());
    expect((await f.coordinator.recover(p)).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
  });
  test('disconnect before authority commit preserves absence as pending and permits exact retry', async () => {
    const p = await f.resume.plan(),
      locker = await f.authorityClient('operator');
    await locker.query('BEGIN');
    await locker.query('SELECT pg_advisory_xact_lock(110013,1)');
    const beginning = f.resume.begin(p).catch((error: unknown) => error);
    await waitForDatabase(
      async () =>
        (
          await f.authorityRoot.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='synthetic-m4b-authority' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    await f.authorityRoot.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND application_name='synthetic-m4b-authority' AND wait_event_type='Lock'",
    );
    expect(await beginning).toMatchObject({ category: 'CONNECTION' });
    await locker.query('ROLLBACK');
    expect((await f.resume.recover(p)).outcome).toBe('PENDING_RECOVERY');
    await f.resume.open(p);
  });
  test('failed authority audit INSERT rolls back authorization and retains previous CLOSE', async () => {
    const p = await f.resume.plan(),
      observer = await f.authorityClient('admin');
    await f.authorityRoot.query('BEGIN');
    await f.authorityRoot.query(
      'SELECT singleton FROM timeline_authority.state WHERE singleton FOR UPDATE',
    );
    const beginning = f.resume.begin(p).catch((error: unknown) => error);
    await waitForDatabase(
      async () =>
        (
          await observer.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='synthetic-m4b-authority' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    await f.authorityRoot.query(
      'ALTER TABLE timeline_authority.audit ADD CONSTRAINT m4c_fault CHECK(revision<5) NOT VALID',
    );
    await f.authorityRoot.query('COMMIT');
    try {
      expect(await beginning).toMatchObject({ category: 'CHECK' });
    } finally {
      await f.authorityRoot.query(
        'ALTER TABLE timeline_authority.audit DROP CONSTRAINT m4c_fault',
      );
    }
    expect(await f.resume.inspect(p)).toBeNull();
    expect((await f.reader.snapshot()).revision).toBe('4');
    await f.resume.open(p);
  });
  test('failed application event INSERT exposes no partial adoption or OPEN control', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const observer = await f.appClient('admin');
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      'SELECT singleton FROM lc_app.application_timeline_control FOR UPDATE',
    );
    const applying = f.resume.apply(p).catch((error: unknown) => error);
    await waitForDatabase(
      async () =>
        (
          await observer.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='language-coach-app-foundation' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    await f.appRoot.query(
      "ALTER TABLE lc_app.application_timeline_events ADD CONSTRAINT m4c_fault CHECK(action<>'open') NOT VALID",
    );
    await f.appRoot.query('COMMIT');
    try {
      expect(await applying).toMatchObject({ category: 'CHECK' });
      expect((await control()).write_state).toBe('CLOSED');
      expect(
        (
          await observer.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM lc_app.resume_adoptions',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      await f.appRoot.query(
        'ALTER TABLE lc_app.application_timeline_events DROP CONSTRAINT m4c_fault',
      );
    }
    await f.resume.open(p);
  });
  it('bounds a real exhausted pool and recovers its connection after refusal', async () => {
    await f.resume.open(await f.resume.plan());
    const db = f.database('runtime', undefined, {
      APPLICATION_PG_POOL_MAX: '1',
      APPLICATION_PG_MAX_PENDING: '1',
      APPLICATION_PG_ACQUIRE_MS: '100',
    });
    const r = createIsolatedWriteRepositories(
        db,
        f.reader,
        'synthetic-m4b-tests',
        'm4c-resume',
      ),
      a = await r.transactions.admit(M4B_OWNER);
    let enteredResolve: () => void = () => undefined,
      release: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    const holding = r.transactions.run(a, async (tx) => {
      await r.profile(tx, { name: 'held' });
      enteredResolve();
      await gate;
    });
    await entered;
    try {
      await expect(
        r.transactions.run(a, (tx) => r.profile(tx, { name: 'denied' })),
      ).rejects.toMatchObject({ category: 'TIMEOUT' });
    } finally {
      release();
      await holding;
    }
    await r.transactions.run(a, (tx) => r.profile(tx, { name: 'usable' }));
    expect((await user()).name).toBe('usable');
    expect(db.metrics().leased).toBe(0);
  });
  it('does not spin on a real app lock timeout and preserves the original retry key', async () => {
    await f.resume.open(await f.resume.plan());
    const r = createIsolatedWriteRepositories(
      f.database('runtime', undefined, { APPLICATION_PG_LOCK_MS: '100' }),
      f.reader,
      'synthetic-m4b-tests',
      'm4c-resume',
    );
    const a = await r.transactions.admit(M4B_OWNER);
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      "SELECT singleton FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE",
    );
    let callbacks = 0;
    try {
      await expect(
        r.transactions.retryDatabaseOnly(
          a,
          async (tx) => {
            callbacks++;
            await r.reset(tx, 0, 'lock-retry');
          },
          { sideEffects: 'none', attempts: 3 },
        ),
      ).rejects.toMatchObject({ category: 'TIMEOUT' });
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    expect(callbacks).toBe(0);
    await r.transactions.run(a, (tx) => r.reset(tx, 0, 'lock-retry'));
    expect((await user()).progress_epoch).toBe('1');
  });
  it('retries a genuine PostgreSQL deadlock without repeating an acknowledged write', async () => {
    await f.resume.open(await f.resume.plan());
    const external = await f.appClient('admin');
    await external.query('BEGIN');
    await external.query("SET LOCAL deadlock_timeout='10s'");
    await external.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      M4B_OWNER,
    ]);
    const r = createIsolatedWriteRepositories(
        f.database('runtime', undefined, { APPLICATION_PG_LOCK_MS: '5000' }),
        f.reader,
        'synthetic-m4b-tests',
        'm4c-resume',
      ),
      a = await r.transactions.admit(M4B_OWNER);
    let attempts = 0;
    const writing = r.transactions.retryDatabaseOnly(
      a,
      async (tx) => {
        attempts++;
        await r.profile(tx, { name: 'once-after-deadlock' });
      },
      { sideEffects: 'none', attempts: 2 },
    );
    await waitForDatabase(
      async () =>
        (
          await f.appRoot.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='language-coach-app-foundation' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    const cycle = external
      .query(
        "SELECT singleton FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE",
      )
      .then(async () => {
        await external.query('ROLLBACK');
      });
    await Promise.all([writing, cycle]);
    expect(attempts).toBe(2);
    expect((await control()).fence_version).toBe('1');
  });
});
