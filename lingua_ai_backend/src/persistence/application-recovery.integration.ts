import { randomUUID } from 'node:crypto';
import { createRecoveryFixture } from './recovery-test-support';
import { M4B_OWNER } from './coordination-test-support';
import { IsolatedRecoveryOrchestrator } from './isolated-recovery-orchestrator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import {
  CommitBoundaryProxy,
  startCoordinationWorker,
  stopCoordinationWorker,
  waitForDatabase,
} from './coordination-fault.test-support';
import { migrateIsolatedRecovery } from './recovery-migrations';
jest.setTimeout(60000);
describe('M4-D real recovery delivery and assessment', () => {
  let f: Awaited<ReturnType<typeof createRecoveryFixture>>;
  beforeEach(async () => {
    f = await createRecoveryFixture();
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('SELF-REVIEW: unsupported adoption authorization is a boolean false', async () => {
    const r = await f.assessment.inspect(randomUUID());
    expect(r.evidence.adoptionAuthorized).toBe(false);
  });
  test('discover durable pending OPEN without local plan and complete with append-only outcome', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const rows = await f.operator.recoveryRead();
    expect(rows[0].plan).toEqual(p);
    expect((await f.recovery.runPending()).outcome).toBe('VERIFIED_COMMITTED');
    expect((await f.reader.snapshot()).mode).toBe('OPEN');
    expect((await f.operator.recoveryRead()).length).toBe(0);
    await expect(
      f.authorityRoot.query(
        'DELETE FROM timeline_authority.recovery_deliveries',
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
  test('discover and resume pending CLOSE using original durable owner identity', async () => {
    await f.resume.open(await f.resume.plan());
    const p = await f.plan();
    await f.coordinator.begin(p);
    expect((await f.recovery.runPending()).outcome).toBe('VERIFIED_COMMITTED');
    expect((await f.reader.snapshot()).mode).toBe('CLOSED');
    expect((await f.operator.inspect(p))?.request.coordinatorId).toBe(
      p.coordinatorId,
    );
  });
  test('new delivery epoch rejects earlier worker and original unfenced executor before finalization', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const t1 = await f.operator.recoveryStart(
        p.intentId,
        randomUUID(),
        randomUUID(),
      ),
      old = f.operator.usingDelivery(t1);
    try {
      const c = new IsolatedResumeCoordinator(
        old,
        f.database('operator'),
        'synthetic-m4c-resume-tests',
      );
      await c.apply(p);
      const t2 = await f.operator.recoveryStart(
        p.intentId,
        randomUUID(),
        randomUUID(),
      );
      expect(t2.epoch).toBe('2');
      await expect(c.record(p, 2)).rejects.toMatchObject({
        code: 'STALE_RECOVERY_WORKER',
      });
      await expect(f.resume.record(p, 2)).rejects.toMatchObject({
        code: 'STALE_RECOVERY_WORKER',
      });
      expect((await f.recovery.runPending()).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
    } finally {
      await old.close();
    }
  });
  test('duplicate delivery is durable/idempotent and immutable request identity cannot be changed', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const id = randomUUID(),
      worker = randomUUID(),
      t = await f.operator.recoveryStart(p.intentId, id, worker);
    expect(await f.operator.recoveryStart(p.intentId, id, worker)).toEqual(t);
    await expect(
      f.operator.recoveryStart(p.intentId, id, randomUUID()),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    await expect(
      f.resume.begin({ ...p, coordinatorId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'STALE_RECOVERY_WORKER' });
    expect((await f.recovery.runPending()).outcome).toBe('VERIFIED_COMMITTED');
  });
  test('attempt budget remains bounded across instances and restarts', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    for (let n = 0; n < 8; n++)
      await f.operator.recoveryStart(p.intentId, randomUUID(), randomUUID());
    expect((await f.recovery.runPending()).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
    expect((await f.resume.inspect(p))?.phase).toBe('PREPARED');
  });
  test('contradictory application inventory is retained and never repaired by discovery', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    await f.appRoot.query(
      "UPDATE lc_app.users SET name='synthetic-corruption' WHERE id=$1",
      [M4B_OWNER],
    );
    expect((await f.recovery.runPending()).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
    expect((await f.resume.inspect(p))?.phase).toBe('PREPARED');
    expect((await f.reader.snapshot()).mode).toBe('CLOSED');
  });
  test('import assessment persists actual provenance but never authorizes generation/store adoption', async () => {
    const before = await f.reader.snapshot(),
      id = randomUUID(),
      a = await f.assessment.inspect(id);
    expect(a.evidence.adoptionAuthorized).toBe(false);
    expect(a.blockers).toContain('INDEPENDENT_HIGH_WATER_REQUIRED');
    expect(await f.assessment.inspect(id)).toEqual(a);
    expect(await f.reader.snapshot()).toEqual(before);
    await f.appRoot.query(
      "UPDATE lc_app.users SET name='different-inventory' WHERE id=$1",
      [M4B_OWNER],
    );
    await expect(f.assessment.inspect(id)).rejects.toMatchObject({
      code: 'COORDINATION_CONFLICT',
    });
  });
  test('roles cannot bypass delivery fences or mutate provenance; missing and hostile inputs fail closed', async () => {
    const p = await f.resume.plan(),
      op = await f.authorityClient('operator'),
      reader = await f.authorityClient('reader');
    await expect(
      op.query('SELECT timeline_authority.begin_resume($1::jsonb)', [
        JSON.stringify(p),
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      reader.query('SELECT timeline_authority.m4d_start($1::jsonb)', [
        JSON.stringify({
          intentId: p.intentId,
          deliveryId: randomUUID(),
          workerId: randomUUID(),
        }),
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      f.operator.recoveryStart(
        "bad'; SELECT 1; --",
        randomUUID(),
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RECOVERY_DELIVERY' });
    expect((await f.recovery.runIntent(randomUUID())).outcome).toBe(
      'PENDING_RECOVERY',
    );
    await expect(
      migrateIsolatedRecovery(f.authorityRoot, f.authorityConfig()),
    ).rejects.toMatchObject({ category: 'DISABLED' });
  });
  test.each(['authority', 'application'])(
    'lost %s commit acknowledgement stays pending and next delivery recovers exact operation',
    async (store) => {
      const p = await f.resume.plan();
      await f.resume.begin(p);
      const proxy = new CommitBoundaryProxy(
          store === 'authority' ? 'authority-postgres' : 'app-postgres',
          'drop-after-commit',
        ),
        port = await proxy.listen();
      try {
        const r = new IsolatedRecoveryOrchestrator(
          store === 'authority' ? f.authority('operator', port) : f.operator,
          f.database('operator', store === 'application' ? port : undefined),
          'synthetic-m4d-recovery-tests',
        );
        if (store === 'authority') proxy.arm();
        if (store === 'application') proxy.armOnQuery('m4c_apply_open');
        expect((await r.runPending()).outcome).toBe('PENDING_RECOVERY');
        await proxy.reached;
        expect((await f.recovery.runPending()).outcome).toBe(
          'VERIFIED_COMMITTED',
        );
      } finally {
        await proxy.close();
      }
    },
  );
  test('competing real connection recoverers converge without duplicate application adoption', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const second = new IsolatedRecoveryOrchestrator(
      f.authority('operator'),
      f.database('operator'),
      'synthetic-m4d-recovery-tests',
    );
    const results = await Promise.all([
      f.recovery.runPending(),
      second.runPending(),
    ]);
    expect(results.some((r) => r.outcome === 'VERIFIED_COMMITTED')).toBe(true);
    expect((await f.resume.recover(p)).outcome).toBe('VERIFIED_COMMITTED');
    const rows = await f.appRoot.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM lc_app.resume_adoptions WHERE intent_id=$1',
      [p.intentId],
    );
    expect(rows.rows[0].n).toBe(1);
  });
  test('post-recovery write and CLOSE/OPEN still use the original transactional generation fence', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    await f.recovery.runPending();
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await r.transactions.run(a, (tx) => r.profile(tx, { name: 'current' }));
    const close = await f.plan();
    await f.coordinator.begin(close);
    await f.recovery.runPending();
    await f.resume.open(await f.resume.plan());
    await expect(
      r.transactions.run(a, (tx) => r.profile(tx, { name: 'stale' })),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
  });
  const worker = (action: 'recover' | 'claim' | 'stale') =>
    startCoordinationWorker(
      {
        appName: f.appName,
        authorityName: f.authorityName,
        appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
        action,
      },
      'recovery',
    );
  test('two separate recovery processes discover the same durable intent and converge', async () => {
    await f.resume.begin(await f.resume.plan());
    await f.application.close(); // release unused fixture slot; operator limit stays two
    const a = worker('recover'),
      b = worker('recover');
    try {
      await Promise.all([a.wait('READY'), b.wait('READY')]);
      a.child.send({ event: 'GO' });
      b.child.send({ event: 'GO' });
      const results = await Promise.all([a.wait('RESULT'), b.wait('RESULT')]);
      expect(results.some((r) => r.code === 'VERIFIED_COMMITTED')).toBe(true);
    } finally {
      await Promise.all([
        stopCoordinationWorker(a.child),
        stopCoordinationWorker(b.child),
      ]);
    }
  });
  test('SIGKILL after durable delivery; fresh process discovers and resumes without original plan', async () => {
    await f.resume.begin(await f.resume.plan());
    const a = worker('claim');
    try {
      await a.wait('CLAIMED');
      await stopCoordinationWorker(a.child);
      const b = worker('recover');
      try {
        await b.wait('READY');
        b.child.send({ event: 'GO' });
        expect((await b.wait('RESULT')).code).toBe('VERIFIED_COMMITTED');
      } finally {
        await stopCoordinationWorker(b.child);
      }
    } finally {
      await stopCoordinationWorker(a.child);
    }
  });
  test('paused old process cannot finalize after another recovery delivery completes', async () => {
    await f.resume.begin(await f.resume.plan());
    const a = worker('stale');
    try {
      await a.wait('VERIFIED');
      expect((await f.recovery.runPending()).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      a.child.send({ event: 'GO' });
      expect((await a.wait('ERROR')).code).toBe('STALE_RECOVERY_WORKER');
    } finally {
      await stopCoordinationWorker(a.child);
    }
  });
  test('generation advance is synthetic admin setup only; stale source assessment never adopts it', async () => {
    await f.resume.open(await f.resume.plan());
    const admission = await f.repositories.transactions.admit(M4B_OWNER);
    await f.coordinator.close(await f.plan());
    const current = await f.reader.snapshot(),
      target = randomUUID();
    let revision = Number(current.revision);
    for (const action of ['maintenance', 'allocate', 'reconcile'])
      await f.authorityRoot.query(
        'SELECT timeline_authority.transition($1::jsonb)',
        [
          JSON.stringify({
            action,
            environment: current.environment,
            storageIdentity: current.storage_identity,
            timelineId: action === 'maintenance' ? current.timeline_id : target,
            eventId: randomUUID(),
            expectedRevision: revision++,
            operatorReference: 'synthetic-m4d-test',
            isolationReference: 'synthetic-fixture-only',
            mongoClosedVersion: 1,
            uploadRecoveryReference: 'synthetic-no-media',
            historyContinuityReference: 'synthetic-fresh',
          }),
        ],
      );
    const assessment = await f.assessment.inspect(randomUUID());
    expect(assessment.evidence.appGeneration).toBe('1');
    expect(assessment.evidence.authorityGeneration).toBe('2');
    expect(assessment.evidence.adoptionAuthorized).toBe(false);
    await expect(f.resume.plan()).rejects.toMatchObject({
      code: 'ADOPTION_REQUIRED',
    });
    await expect(
      f.repositories.transactions.run(admission, (tx) =>
        f.repositories.profile(tx, { name: 'old-generation' }),
      ),
    ).rejects.toBeDefined();
  });
  test('SELF-REVIEW: delivery replay after coordinator restart preserves durable identity', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const id = randomUUID();
    expect((await f.recovery.runIntent(p.intentId, id)).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
    const restarted = new IsolatedRecoveryOrchestrator(
      f.authority('operator'),
      f.database('operator'),
      'synthetic-m4d-recovery-tests',
    );
    expect((await restarted.runIntent(p.intentId, id)).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
  });
  test('SELF-REVIEW: immutable import evidence rejects missing or substituted source keys', async () => {
    const a = await f.assessment.inspect(randomUUID()),
      e: Record<string, string | boolean> = { ...a.evidence };
    delete e.appTimelineId;
    e.unexpected = 'synthetic';
    const op = await f.authorityClient('operator');
    await expect(
      op.query(
        'SELECT timeline_authority.m4d_assess_import($1::jsonb,$2::jsonb)',
        [
          JSON.stringify({ kind: 'ASSESS_IMPORT', assessmentId: randomUUID() }),
          JSON.stringify(e),
        ],
      ),
    ).rejects.toMatchObject({ code: 'P0001' });
  });
  test('lost outcome COMMIT acknowledgement is resolved by exact delivery replay after restart', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const id = randomUUID(),
      proxy = new CommitBoundaryProxy(
        'authority-postgres',
        'drop-after-commit',
      ),
      port = await proxy.listen();
    try {
      proxy.armOnQuery('m4d_finish');
      const r = new IsolatedRecoveryOrchestrator(
        f.authority('operator', port),
        f.database('operator'),
        'synthetic-m4d-recovery-tests',
      );
      expect((await r.runIntent(p.intentId, id)).outcome).toBe(
        'PENDING_RECOVERY',
      );
      await proxy.reached;
      const restarted = new IsolatedRecoveryOrchestrator(
        f.authority('operator'),
        f.database('operator'),
        'synthetic-m4d-recovery-tests',
      );
      expect((await restarted.runIntent(p.intentId, id)).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
    } finally {
      await proxy.close();
    }
  });
  test('old application COMMIT can precede the new recovery barrier but old worker cannot finalize', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const t = await f.operator.recoveryStart(
        p.intentId,
        randomUUID(),
        randomUUID(),
      ),
      old = f.operator.usingDelivery(t),
      proxy = new CommitBoundaryProxy('app-postgres', 'pause-before-commit'),
      port = await proxy.listen();
    try {
      const c = new IsolatedResumeCoordinator(
        old,
        f.database('operator', port),
        'synthetic-m4c-resume-tests',
      );
      proxy.arm();
      const applying = c.apply(p);
      await proxy.reached;
      const recovery = f.recovery.runPending();
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ waiting: boolean }>(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%m4c_apply_open%') AS waiting",
            )
          ).rows[0].waiting,
      );
      proxy.resume();
      await applying;
      expect((await recovery).outcome).toBe('VERIFIED_COMMITTED');
      await expect(c.record(p, 2)).rejects.toMatchObject({
        code: 'STALE_RECOVERY_WORKER',
      });
    } finally {
      proxy.resume();
      await proxy.close();
      await old.close();
    }
  });
  test('failed immutable outcome INSERT cannot expose a successful recovery journal', async () => {
    const p = await f.resume.plan();
    await f.resume.begin(p);
    const t = await f.operator.recoveryStart(
        p.intentId,
        randomUUID(),
        randomUUID(),
      ),
      scoped = f.operator.usingDelivery(t);
    try {
      await new IsolatedResumeCoordinator(
        scoped,
        f.database('operator'),
        'synthetic-m4c-resume-tests',
      ).open(p);
      const observer = await f.authorityClient('admin');
      await f.authorityRoot.query('BEGIN');
      await f.authorityRoot.query(
        'SELECT singleton FROM timeline_authority.state WHERE singleton FOR UPDATE',
      );
      const finish = f.operator
        .recoveryFinish(t, 'VERIFIED_COMMITTED', 'MATCHING_DURABLE_EVIDENCE')
        .catch((e: unknown) => e);
      await waitForDatabase(
        async () =>
          (
            await observer.query<{ waiting: boolean }>(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='synthetic-m4b-authority' AND wait_event_type='Lock') AS waiting",
            )
          ).rows[0].waiting,
      );
      await f.authorityRoot.query(
        "ALTER TABLE timeline_authority.recovery_outcomes ADD CONSTRAINT m4d_fault CHECK(outcome<>'VERIFIED_COMMITTED') NOT VALID",
      );
      await f.authorityRoot.query('COMMIT');
      try {
        expect(await finish).toMatchObject({ category: 'CHECK' });
      } finally {
        await f.authorityRoot.query(
          'ALTER TABLE timeline_authority.recovery_outcomes DROP CONSTRAINT m4d_fault',
        );
      }
      expect(await f.operator.recoveryOutcome(t.deliveryId)).toBeNull();
      await f.operator.recoveryFinish(
        t,
        'VERIFIED_COMMITTED',
        'MATCHING_DURABLE_EVIDENCE',
      );
    } finally {
      await scoped.close();
    }
  });
});
