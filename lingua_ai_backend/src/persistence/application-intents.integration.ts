import {
  createCoordinationFixture,
  provisionCoordinationBase,
  M4B_OWNER,
  M4B_OTHER,
} from './coordination-test-support';
import { ApplicationPgError } from './pg-errors';
import type {
  IsolatedAdmission,
  IsolatedWriteTx,
} from './isolated-write-transaction';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import {
  migrateIsolatedCoordination,
  loadCoordinationMigration,
} from './coordination-migrations';
import {
  CommitBoundaryProxy,
  startCoordinationWorker,
  stopCoordinationWorker,
  waitForDatabase,
} from './coordination-fault.test-support';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { randomUUID } from 'node:crypto';

jest.setTimeout(30000);
let f: Awaited<ReturnType<typeof createCoordinationFixture>>;
beforeEach(async () => {
  f = await createCoordinationFixture();
});
afterEach(async () => {
  await f?.dispose();
});
const control = async () =>
  (
    await f.appRoot.query<Record<string, unknown>>(
      'SELECT * FROM lc_app.application_timeline_control',
    )
  ).rows[0];
const user = async (owner = M4B_OWNER) =>
  (
    await f.appRoot.query<{
      name: string;
      total_xp: string;
      progress_epoch: string;
    }>('SELECT name,total_xp,progress_epoch FROM lc_app.users WHERE id=$1', [
      owner,
    ])
  ).rows[0];
describe('real independent authority + application coordination', () => {
  it('uses different clusters with verified inactive schemas and denied legacy bypasses', async () => {
    expect(f.appName).not.toBe(f.authorityName);
    const actor = await f.authorityClient();
    await expect(
      actor.query('SELECT timeline_authority.transition($1::jsonb)', ['{}']),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      actor.query("UPDATE timeline_authority.state SET mode='OPEN'"),
    ).rejects.toMatchObject({ code: '42501' });
    const state = await f.reader.snapshot();
    expect(state.mode).toBe('OPEN');
    expect(state.coordination_protocol).toBe(2);
    expect(await f.database().health()).toBe(false); // M3 cannot accept the new catalog
  });
  it('atomically fences existing M3 profile/completion/reset and permanent recovery', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await r.transactions.run(a, (tx) => r.profile(tx, { name: 'Scoped' }));
    await r.transactions.run(a, (tx) =>
      r.complete(tx, {
        lessonId: 'fixture-en-one',
        score: 90,
        progressEpoch: 0,
      }),
    );
    expect((await user()).total_xp).toBe('10');
    const reset = await r.transactions.run(a, (tx) =>
      r.reset(tx, 0, 'owner-reset'),
    );
    const replay = await r.transactions.run(a, (tx) =>
      r.reset(tx, 0, 'owner-reset'),
    );
    expect(replay).toEqual(reset);
    expect(
      await r.transactions.run(a, (tx) => r.recoverReset(tx, 0, 'owner-reset')),
    ).toEqual(reset);
    expect((await user()).progress_epoch).toBe('1');
    expect((await user()).total_xp).toBe('0');
    expect((await control()).fence_version).toBe('5');
    expect(await user(M4B_OTHER)).toMatchObject({
      name: 'Two',
      progress_epoch: '0',
    });
  });
  it('completes CLOSE in four immutable phases and replays the exact latest plan', async () => {
    const plan = await f.plan();
    const result = await f.coordinator.close(plan);
    expect(result.phase).toBe('COMPLETE');
    expect((await control()).write_state).toBe('CLOSED');
    expect((await f.reader.snapshot()).mode).toBe('CLOSED');
    expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
    expect(
      (
        await f.authorityRoot.query<{ count: string }>(
          'SELECT count(*) FROM timeline_authority.coordination_steps',
        )
      ).rows[0].count,
    ).toBe('4');
    await expect(
      f.authorityRoot.query(
        'DELETE FROM timeline_authority.coordination_steps',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      f.appRoot.query('DELETE FROM lc_app.application_timeline_events'),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('leaves durable PREPARED CLOSED admission when app step is not yet committed', async () => {
    const plan = await f.plan(),
      a = await f.repositories.transactions.admit(M4B_OWNER);
    expect((await f.coordinator.begin(plan)).phase).toBe('PREPARED');
    expect((await control()).write_state).toBe('OPEN');
    await expect(
      f.repositories.transactions.run(a, (tx) =>
        f.repositories.profile(tx, { name: 'stale' }),
      ),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    await expect(f.coordinator.record(plan, 2)).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
    });
    expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
    expect((await user()).name).toBe('One');
  });
  it('rejects absent/forged/cross-composition admissions and transaction escape', async () => {
    const r = f.repositories;
    await expect(
      r.transactions.run({} as IsolatedAdmission, () =>
        Promise.resolve(undefined),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_ADMISSION' });
    const second = createIsolatedWriteRepositories(
      f.database(),
      f.reader,
      'synthetic-m4b-tests',
    );
    const a = await r.transactions.admit(M4B_OWNER);
    await expect(
      second.transactions.run(a, () => Promise.resolve(undefined)),
    ).rejects.toMatchObject({ code: 'INVALID_ADMISSION' });
    let escaped: IsolatedWriteTx | undefined;
    await r.transactions.run(a, async (tx) => {
      escaped = tx;
      await r.profile(tx, { name: 'Scoped' });
      await expect(f.database().inspect('SELECT 1')).rejects.toMatchObject({
        category: 'TRANSACTION_USAGE',
      });
      await expect(
        r.transactions.run(a, () => Promise.resolve(undefined)),
      ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    });
    await expect(r.profile(escaped!, { name: 'late' })).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
  });
  it('poisons swallowed business errors so earlier writes cannot partially commit', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, async (tx) => {
        await r.profile(tx, { name: 'must-rollback' });
        await r
          .complete(tx, { lessonId: 'missing', score: 1, progressEpoch: 0 })
          .catch(() => undefined);
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect((await user()).name).toBe('One');
    expect((await control()).fence_version).toBe('0');
  });
  it('allows retry only for known aborted DB failures within a bounded policy', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    let attempts = 0;
    await r.transactions.retryDatabaseOnly(
      a,
      async (tx) => {
        attempts++;
        await r.profile(tx, { name: 'once' });
        if (attempts === 1)
          throw new ApplicationPgError('SERIALIZATION', '40001');
      },
      { sideEffects: 'none', attempts: 2 },
    );
    expect(attempts).toBe(2);
    expect((await control()).fence_version).toBe('1');
    attempts = 0;
    await expect(
      r.transactions.retryDatabaseOnly(
        a,
        () => {
          attempts++;
          return Promise.reject(new ApplicationPgError('UNKNOWN_COMMIT'));
        },
        { sideEffects: 'none', attempts: 2 },
      ),
    ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
    expect(attempts).toBe(1);
  });
  it('verifies repeated sealed migrations without changing evidence', async () => {
    await migrateIsolatedCoordination(
      f.appMigrator,
      'application',
      f.appConfig('migrator'),
      'synthetic-m4b-tests',
    );
    await migrateIsolatedCoordination(
      f.authorityRoot,
      'authority',
      f.authorityConfig(),
      'synthetic-m4b-tests',
    );
    expect((await f.reader.snapshot()).revision).toBe('2');
  });
  it('serializes simultaneous duplicate delivery and rejects a different pending owner/plan', async () => {
    const plan = await f.plan();
    const results = await Promise.all([
      f.coordinator.begin(plan),
      f.coordinator.begin(plan),
    ]);
    expect(results.map((result) => result.phase)).toEqual([
      'PREPARED',
      'PREPARED',
    ]);
    await expect(
      f.coordinator.begin({ ...plan, intentId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    await expect(
      f.coordinator.begin({ ...plan, coordinatorId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    await expect(f.coordinator.complete(plan)).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
    });
    expect(
      (
        await f.authorityRoot.query<{ count: string }>(
          'SELECT count(*) FROM timeline_authority.coordination_intents',
        )
      ).rows[0].count,
    ).toBe('1');
    await f.coordinator.close(plan);
  });
  it('enforces exact monotonic steps, evidence and latest-step retry', async () => {
    const plan = await f.plan();
    await f.coordinator.begin(plan);
    await f.coordinator.apply(plan);
    await expect(f.coordinator.record(plan, 3)).rejects.toMatchObject({
      code: 'COORDINATION_CONFLICT',
    });
    const evidence = await f.coordinator.observe(plan);
    await expect(
      f.operator.record(plan, 2, { ...evidence, controlVersion: '99' }),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    expect((await f.coordinator.record(plan, 2)).phase).toBe('APP_COMMITTED');
    expect((await f.coordinator.record(plan, 2)).phase).toBe('APP_COMMITTED');
    await f.coordinator.record(plan, 3);
    await expect(f.coordinator.record(plan, 2)).rejects.toMatchObject({
      code: 'COORDINATION_CONFLICT',
    });
    await f.coordinator.complete(plan);
  });
  it('denies new writes with app CLOSED or missing/mismatched app generation binding', async () => {
    const a = await f.repositories.transactions.admit(M4B_OWNER);
    await f.appRoot.query(
      "UPDATE lc_app.application_timeline_control SET write_state='CLOSED'",
    );
    await expect(
      f.repositories.transactions.run(a, (tx) =>
        f.repositories.profile(tx, { name: 'denied' }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_OR_CLOSED_FENCE' });
    expect((await user()).name).toBe('One');
  });
  it('rejects malformed plans and metadata before any durable mutation', async () => {
    const plan = await f.plan(),
      op = await f.authorityClient(),
      app = await f.appClient();
    for (const input of [
      null,
      {},
      { ...plan, kind: 'OPEN' },
      { ...plan, expectedRevision: '02' },
      { ...plan, generation: '0' },
      { ...plan, coordinatorId: "'; DROP TABLE timeline_authority.state;--" },
      { ...plan, extra: 'x' },
      { ...plan, expectedControlVersion: 0 },
    ]) {
      await expect(
        op.query('SELECT timeline_authority.begin_coordination($1::jsonb)', [
          JSON.stringify(input),
        ]),
      ).rejects.toMatchObject({ message: 'INVALID_COORDINATION_PLAN' });
    }
    for (const metadata of [
      null,
      {},
      {
        dataTimelineId: plan.dataTimelineId,
        authorityGeneration: '99',
        authorityRevision: '2',
        controlVersion: '0',
        storageIdentity: plan.appStorageIdentity,
        databaseInstanceId: plan.appDatabaseInstanceId,
      },
    ]) {
      await expect(
        app.query(
          'SELECT lc_app.m4b_touch_fence($1::jsonb,$2::text,$3::text)',
          [
            JSON.stringify(metadata),
            plan.environment,
            plan.authorityStorageIdentity,
          ],
        ),
      ).rejects.toBeDefined();
    }
    expect((await f.reader.snapshot()).revision).toBe('2');
    expect((await control()).fence_version).toBe('0');
  });
  it('binds every facade operation to its admitted user and safely parameterizes payloads', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER),
      other = await r.transactions.admit(M4B_OTHER);
    await expect(
      r.transactions.run(a, (tx) =>
        r.profile(tx, { name: 'changed', userId: M4B_OTHER } as {
          name: string;
        }),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    const payload = "'; UPDATE lc_app.users SET name='injected';--";
    await r.transactions.run(a, (tx) => r.profile(tx, { name: payload }));
    await r.transactions.run(a, (tx) => r.reset(tx, 0, 'only-owner'));
    await expect(
      r.transactions.run(other, (tx) => r.recoverReset(tx, 0, 'only-owner')),
    ).rejects.toMatchObject({ code: 'RESET_NOT_COMMITTED' });
    expect((await user()).name).toBe(payload);
    expect((await user(M4B_OTHER)).name).toBe('Two');
  });
  it('CLOSE never holds authority H0 while waiting for app A0; writer final check aborts', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER),
      plan = await f.plan();
    let enteredResolve: () => void = () => undefined,
      release: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    const writing = r.transactions
      .run(a, async (tx) => {
        await r.profile(tx, { name: 'must-abort' });
        enteredResolve();
        await gate;
      })
      .catch((error: unknown) => error);
    await entered;
    await f.coordinator.begin(plan);
    const closing = f.coordinator.apply(plan);
    await waitForDatabase(
      async () =>
        (
          await f.appRoot.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='language-coach-app-foundation' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    const observer = await f.authorityClient();
    await observer.query('BEGIN');
    expect(
      (
        await observer.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_xact_lock(110013,1) AS locked',
        )
      ).rows[0].locked,
    ).toBe(true);
    await observer.query('ROLLBACK');
    release();
    expect(await writing).toMatchObject({ code: 'AUTHORITY_CLOSED' });
    await closing;
    await f.coordinator.close(plan);
    expect((await user()).name).toBe('One');
  });
  it('permits a writer already past final check to commit before the app barrier, never after it', async () => {
    const proxy = new CommitBoundaryProxy(
        'app-postgres',
        'pause-before-commit',
      ),
      port = await proxy.listen();
    try {
      const r = createIsolatedWriteRepositories(
          f.database('runtime', port),
          f.reader,
          'synthetic-m4b-tests',
        ),
        a = await r.transactions.admit(M4B_OWNER),
        plan = await f.plan();
      proxy.arm();
      const writing = r.transactions.run(a, (tx) =>
        r.profile(tx, { name: 'before-barrier' }),
      );
      await proxy.reached;
      await f.coordinator.begin(plan);
      const closing = f.coordinator.apply(plan);
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ waiting: boolean }>(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock') AS waiting",
            )
          ).rows[0].waiting,
      );
      proxy.resume();
      await writing;
      await closing;
      await f.coordinator.close(plan);
      expect((await user()).name).toBe('before-barrier');
      await expect(
        r.transactions.run(a, (tx) => r.profile(tx, { name: 'after-barrier' })),
      ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    } finally {
      proxy.resume();
      await proxy.close();
    }
  });
  it('classifies lost authority COMMIT response as unknown and recovers exact persisted intent', async () => {
    const proxy = new CommitBoundaryProxy(
        'authority-postgres',
        'drop-after-commit',
      ),
      port = await proxy.listen();
    try {
      const plan = await f.plan(),
        authority = f.authority('operator', port);
      proxy.arm();
      await expect(authority.begin(plan)).rejects.toMatchObject({
        code: 'UNKNOWN_AUTHORITY_COMMIT',
      });
      await proxy.reached;
      expect((await f.operator.inspect(plan))?.phase).toBe('PREPARED');
      expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
    } finally {
      await proxy.close();
    }
  });
  it('recovers a reset after a real successful COMMIT whose response was lost', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      const r = createIsolatedWriteRepositories(
          f.database('runtime', port),
          f.reader,
          'synthetic-m4b-tests',
        ),
        a = await r.transactions.admit(M4B_OWNER);
      let attempts = 0;
      proxy.arm();
      await expect(
        r.transactions.retryDatabaseOnly(
          a,
          async (tx) => {
            attempts++;
            return r.reset(tx, 0, 'uncertain-reset');
          },
          { sideEffects: 'none', attempts: 3 },
        ),
      ).rejects.toMatchObject({ code: 'UNKNOWN_APPLICATION_COMMIT' });
      await proxy.reached;
      expect(attempts).toBe(1);
      expect((await user()).progress_epoch).toBe('1');
      const admission = await f.repositories.transactions.admit(M4B_OWNER);
      const receipt = await f.repositories.transactions.run(admission, (tx) =>
        f.repositories.recoverReset(tx, 0, 'uncertain-reset'),
      );
      expect(
        await f.repositories.transactions.run(admission, (tx) =>
          f.repositories.reset(tx, 0, 'uncertain-reset'),
        ),
      ).toEqual(receipt);
      expect((await user()).progress_epoch).toBe('1');
    } finally {
      await proxy.close();
    }
  });
  it('recovers a committed app CLOSE after a lost app COMMIT response', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      const plan = await f.plan(),
        coordinator = new IsolatedCloseCoordinator(
          f.operator,
          f.database('operator', port),
          'synthetic-m4b-tests',
        );
      await coordinator.begin(plan);
      proxy.arm();
      await expect(coordinator.apply(plan)).rejects.toMatchObject({
        code: 'UNKNOWN_APPLICATION_COMMIT',
      });
      await proxy.reached;
      expect((await control()).write_state).toBe('CLOSED');
      expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
      expect(
        (
          await f.appRoot.query<{ count: string }>(
            'SELECT count(*) FROM lc_app.application_timeline_events WHERE event_id=$1',
            [plan.appEventId],
          )
        ).rows[0].count,
      ).toBe('1');
    } finally {
      await proxy.close();
    }
  });
  it('pending real effects block completion while owner settlement remains available', async () => {
    const owner = await f.authorityClient('reader'),
      effect = randomUUID(),
      plan = await f.plan();
    await owner.query(
      "SELECT timeline_authority.begin_file_effect('synthetic-m4b','synthetic-m4b-authority',$1,1,$2,'readiness-probe')",
      [plan.dataTimelineId, effect],
    );
    await f.coordinator.begin(plan);
    await f.coordinator.apply(plan);
    await f.coordinator.record(plan, 2);
    await f.coordinator.record(plan, 3);
    await expect(f.coordinator.complete(plan)).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
    });
    await owner.query('SELECT timeline_authority.finish_file_effect($1)', [
      effect,
    ]);
    expect((await f.coordinator.complete(plan)).phase).toBe('COMPLETE');
  });
  it.each(['PREPARED', 'APP_PERSISTED', 'APP_COMMITTED', 'VERIFIED'])(
    'recovers after SIGKILL of coordinator at %s',
    async (phase) => {
      const plan = await f.plan(),
        worker = startCoordinationWorker({
          action: 'crash-phase',
          phase,
          plan,
          appName: f.appName,
          authorityName: f.authorityName,
          appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
        });
      try {
        await worker.wait('PHASE_PERSISTED');
        await stopCoordinationWorker(worker.child);
        expect((await f.reader.snapshot()).mode).toBe('CLOSED');
        expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
        expect(
          (
            await f.authorityRoot.query<{ count: string }>(
              'SELECT count(*) FROM timeline_authority.coordination_steps',
            )
          ).rows[0].count,
        ).toBe('4');
      } finally {
        await stopCoordinationWorker(worker.child);
      }
    },
  );
  it('serializes two real writer processes and rejects stale writer across CLOSE', async () => {
    const first = startCoordinationWorker({
      action: 'writer',
      owner: M4B_OWNER,
      name: 'first',
      appName: f.appName,
      authorityName: f.authorityName,
      appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
    });
    let second: ReturnType<typeof startCoordinationWorker> | undefined;
    try {
      await first.wait('HELD');
      second = startCoordinationWorker({
        action: 'writer',
        owner: M4B_OTHER,
        name: 'second',
        appName: f.appName,
        authorityName: f.authorityName,
        appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
      });
      // Keep cold TypeScript startup outside the unchanged database-lock budget.
      await second.wait('READY');
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ waiting: boolean }>(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock') AS waiting",
            )
          ).rows[0].waiting,
      );
      first.child.send('GO');
      await first.wait('COMMITTED');
      await second.wait('HELD');
      const plan = await f.plan();
      await f.coordinator.begin(plan);
      second.child.send('GO');
      await waitForDatabase(() =>
        Promise.resolve(
          second!.messages.some((message) => message.event === 'ERROR'),
        ),
      );
      expect(
        second.messages.find((message) => message.event === 'ERROR'),
      ).toMatchObject({ code: 'AUTHORITY_CLOSED' });
      await f.coordinator.close(plan);
      expect((await user()).name).toBe('first');
      expect((await user(M4B_OTHER)).name).toBe('Two');
    } finally {
      await stopCoordinationWorker(first.child);
      if (second) await stopCoordinationWorker(second.child);
    }
  });
  it('fails closed on an authority binding changed without immutable audit continuity', async () => {
    await f.authorityRoot.query(
      "UPDATE timeline_authority.state SET application_storage_identity='synthetic-wrong'",
    );
    await expect(
      f.repositories.transactions.admit(M4B_OWNER),
    ).rejects.toMatchObject({ code: 'AUTHORITY_STATE_INVALID' });
    expect((await control()).fence_version).toBe('0');
  });
  it('classifies authority disconnection before its transaction commits without false success', async () => {
    const plan = await f.plan(),
      locker = await f.authorityClient();
    await locker.query('BEGIN');
    await locker.query('SELECT pg_advisory_xact_lock(110013,1)');
    const result = f.coordinator.begin(plan).catch((error: unknown) => error);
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
    expect(await result).toMatchObject({ category: 'CONNECTION' });
    await locker.query('ROLLBACK');
    expect(await f.operator.inspect(plan)).toBeNull();
    expect((await f.reader.snapshot()).mode).toBe('OPEN');
    await f.coordinator.close(plan);
  });
  it('classifies a lost COMPLETE acknowledgement as unknown and inspects exact completion', async () => {
    const proxy = new CommitBoundaryProxy(
        'authority-postgres',
        'drop-after-commit',
      ),
      port = await proxy.listen();
    try {
      const plan = await f.plan();
      await f.coordinator.begin(plan);
      await f.coordinator.apply(plan);
      await f.coordinator.record(plan, 2);
      await f.coordinator.record(plan, 3);
      proxy.arm();
      await expect(
        f.authority('operator', port).complete(plan),
      ).rejects.toMatchObject({ code: 'UNKNOWN_AUTHORITY_COMMIT' });
      await proxy.reached;
      expect((await f.operator.inspect(plan))?.phase).toBe('COMPLETE');
      expect((await f.coordinator.close(plan)).phase).toBe('COMPLETE');
    } finally {
      await proxy.close();
    }
  });
  it('retains a PREPARED intent and no partial app evidence after failed event write', async () => {
    const plan = await f.plan();
    const observer = await f.appClient('admin');
    await f.coordinator.begin(plan);
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      "SELECT singleton FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE",
    );
    const applying = f.coordinator.apply(plan).catch((error: unknown) => error);
    await waitForDatabase(
      async () =>
        (
          await observer.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='language-coach-app-foundation' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    await f.appRoot.query(
      "ALTER TABLE lc_app.application_timeline_events ADD CONSTRAINT m4b_fault CHECK(action<>'close') NOT VALID",
    );
    await f.appRoot.query('COMMIT');
    try {
      expect(await applying).toMatchObject({ category: 'CHECK' });
      expect((await control()).write_state).toBe('OPEN');
      expect(
        (
          await f.appRoot.query(
            'SELECT 1 FROM lc_app.application_timeline_events WHERE event_id=$1',
            [plan.appEventId],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await f.appRoot.query(
        'ALTER TABLE lc_app.application_timeline_events DROP CONSTRAINT m4b_fault',
      );
    }
    expect((await f.operator.inspect(plan))?.phase).toBe('PREPARED');
    await f.coordinator.close(plan);
  });
  it('rolls back authority closure if its immutable audit INSERT fails', async () => {
    const plan = await f.plan();
    const observer = await f.authorityClient('admin');
    await f.authorityRoot.query('BEGIN');
    await f.authorityRoot.query(
      'SELECT singleton FROM timeline_authority.state WHERE singleton FOR UPDATE',
    );
    const beginning = f.coordinator
      .begin(plan)
      .catch((error: unknown) => error);
    await waitForDatabase(
      async () =>
        (
          await observer.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='synthetic-m4b-authority' AND wait_event_type='Lock') AS waiting",
          )
        ).rows[0].waiting,
    );
    await f.authorityRoot.query(
      'ALTER TABLE timeline_authority.audit ADD CONSTRAINT m4b_fault CHECK(revision<3) NOT VALID',
    );
    await f.authorityRoot.query('COMMIT');
    try {
      expect(await beginning).toMatchObject({ category: 'CHECK' });
      expect((await control()).write_state).toBe('OPEN');
    } finally {
      await f.authorityRoot.query(
        'ALTER TABLE timeline_authority.audit DROP CONSTRAINT m4b_fault',
      );
    }
    expect((await f.reader.snapshot()).revision).toBe('2');
    expect(await f.operator.inspect(plan)).toBeNull();
    await f.coordinator.close(plan);
  });
  it('bounds a real exhausted pool and recovers its connection after refusal', async () => {
    const db = f.database('runtime', undefined, {
      APPLICATION_PG_POOL_MAX: '1',
      APPLICATION_PG_MAX_PENDING: '1',
      APPLICATION_PG_ACQUIRE_MS: '100',
    });
    const r = createIsolatedWriteRepositories(
        db,
        f.reader,
        'synthetic-m4b-tests',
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
    const r = createIsolatedWriteRepositories(
      f.database('runtime', undefined, { APPLICATION_PG_LOCK_MS: '100' }),
      f.reader,
      'synthetic-m4b-tests',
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
  it('cancels a live query at the original transaction deadline and destroys its connection', async () => {
    const db = f.database(),
      r = createIsolatedWriteRepositories(db, f.reader, 'synthetic-m4b-tests'),
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(
        a,
        async (tx) => {
          await r.profile(tx, { name: 'timeout-abort' });
          await r.transactions.query(tx, 'SELECT pg_sleep(1)');
        },
        { timeoutMs: 250 },
      ),
    ).rejects.toMatchObject({ category: 'TIMEOUT' });
    await waitForDatabase(() => Promise.resolve(db.metrics().leased === 0));
    expect((await user()).name).toBe('One');
    await r.transactions.run(a, (tx) => r.profile(tx, { name: 'fresh' }));
    expect((await user()).name).toBe('fresh');
  });
  it('rejects an old admission after actual authority generation advances in synthetic admin setup', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER),
      plan = await f.plan();
    await f.coordinator.close(plan);
    const B = '22222222-2222-4222-8222-222222222222';
    let revision = 4;
    // Real authority SQL changes, but administrator-only legacy setup is NOT
    // validated M4 IMPORT/INSTALL/recovery. Normal operator access is revoked.
    for (const action of ['maintenance', 'allocate', 'reconcile', 'open']) {
      const request = {
        action,
        environment: plan.environment,
        storageIdentity: plan.authorityStorageIdentity,
        timelineId: action === 'maintenance' ? plan.dataTimelineId : B,
        eventId: randomUUID(),
        expectedRevision: revision++,
        operatorReference: 'synthetic-m4b-test',
        isolationReference: 'synthetic-fixture',
        mongoClosedVersion: 1,
        uploadRecoveryReference: 'synthetic-no-media',
        historyContinuityReference: 'synthetic-fresh',
      };
      await f.authorityRoot.query(
        'SELECT timeline_authority.transition($1::jsonb)',
        [JSON.stringify(request)],
      );
    }
    expect((await f.reader.snapshot()).generation).toBe('2');
    await expect(
      r.transactions.run(a, (tx) =>
        r.profile(tx, { name: 'stale-generation' }),
      ),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    const fresh = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(fresh, (tx) =>
        r.profile(tx, { name: 'uninstalled-generation' }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_OR_CLOSED_FENCE' });
    await expect(f.coordinator.close(plan)).rejects.toMatchObject({
      code: 'COORDINATION_CONFLICT',
    });
    expect((await user()).name).toBe('One');
  });
  it('SELF-REVIEW: a sealed schema without its committed migration receipt is not idempotent success', async () => {
    const base = await provisionCoordinationBase();
    try {
      await base.appMigrator.query('SET ROLE lc_app_owner');
      await base.appMigrator.query(
        loadCoordinationMigration('application').sql,
      );
      await base.appMigrator.query('RESET ROLE');
      await expect(
        migrateIsolatedCoordination(
          base.appMigrator,
          'application',
          base.appConfig('migrator'),
          'synthetic-m4b-tests',
        ),
      ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
    } finally {
      await base.dispose();
    }
  });
  it('SELF-REVIEW: swallowed concurrent use cannot commit earlier profile changes', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, async (tx) => {
        await r.profile(tx, { name: 'partial' });
        const pending = r.transactions.query(tx, 'SELECT pg_sleep(0.05)');
        await r.profile(tx, { name: 'parallel' }).catch(() => undefined);
        await pending;
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect((await user()).name).toBe('One');
  });
  it('SELF-REVIEW: the app fence must bind the exact authority environment/store', async () => {
    // Administrator-only synthetic restore-corruption fault, with the catalog
    // restored to its sealed structure before attempting any supported write.
    await f.appRoot.query(
      'ALTER TABLE lc_app.coordination_binding DISABLE TRIGGER immutable_coordination_binding',
    );
    await f.appRoot.query(
      "UPDATE lc_app.coordination_binding SET authority_environment='synthetic-other'",
    );
    await f.appRoot.query(
      'ALTER TABLE lc_app.coordination_binding ENABLE TRIGGER immutable_coordination_binding',
    );
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, (tx) => r.profile(tx, { name: 'wrong-authority' })),
    ).rejects.toMatchObject({ code: 'STALE_OR_CLOSED_FENCE' });
    expect((await user()).name).toBe('One');
  });
  it('rejects an authority connected to another independently provisioned application instance', async () => {
    const other = await createCoordinationFixture();
    try {
      expect(other.appIdentity.databaseInstanceId).not.toBe(
        f.appIdentity.databaseInstanceId,
      );
      const wrong = createIsolatedWriteRepositories(
        f.database(),
        other.reader,
        'synthetic-m4b-tests',
      );
      await expect(wrong.transactions.admit(M4B_OWNER)).rejects.toMatchObject({
        code: 'AUTHORITY_CLOSED',
      });
    } finally {
      await other.dispose();
    }
  });
  it.each(['application', 'authority'] as const)(
    'SELF-REVIEW: migration refuses an active legacy %s consumer',
    async (store) => {
      const base = await provisionCoordinationBase();
      try {
        if (store === 'application') await base.appClient();
        else await base.authorityClient();
        await expect(
          migrateIsolatedCoordination(
            store === 'application' ? base.appMigrator : base.authorityRoot,
            store,
            store === 'application'
              ? base.appConfig('migrator')
              : base.authorityConfig(),
            'synthetic-m4b-tests',
          ),
        ).rejects.toMatchObject({ category: 'DISABLED' });
      } finally {
        await base.dispose();
      }
    },
  );
});
