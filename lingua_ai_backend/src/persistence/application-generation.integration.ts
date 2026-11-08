import { randomUUID } from 'node:crypto';
import { createGenerationFixture } from './generation-test-support';
import { IsolatedHighWater } from './isolated-high-water';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { IsolatedAuthority } from './isolated-authority';
import { M4B_OWNER } from './coordination-test-support';
import { captureSealPlan } from './generation-contract';
import {
  inspectQuarantineInventory,
  verifyQuarantineCandidate,
} from './quarantine-import.test-support';
import {
  CommitBoundaryProxy,
  startCoordinationWorker,
  stopCoordinationWorker,
} from './coordination-fault.test-support';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
jest.setTimeout(60000);
describe('M4-E real isolated checkpoint and SEAL', () => {
  let f: Awaited<ReturnType<typeof createGenerationFixture>>;
  beforeEach(async () => {
    f = await createGenerationFixture();
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('SELF-REVIEW: quarantine inventory uses one real snapshot across concurrent table changes', async () => {
    await f.appRoot.query(
      "INSERT INTO lc_app.chat_barriers(id,user_id,target_language,revision) VALUES('444444444444444444444444',$1,'en',0)",
      [M4B_OWNER],
    );
    const before = await inspectQuarantineInventory(f.appRoot);
    const other = await f.appClient('admin');
    let changed = false;
    const interleaved = new Proxy(f.appRoot, {
      get(target, key) {
        if (key !== 'query') return Reflect.get(target, key) as unknown;
        return async (sql: string, values?: unknown[]) => {
          const result = await target.query(sql, values);
          if (!changed && sql.includes('FROM lc_app.chat_barriers t')) {
            changed = true;
            await other.query('BEGIN');
            await other.query('UPDATE lc_app.chat_barriers SET revision=1');
            await other.query(
              "UPDATE lc_app.users SET name='atomic-paired-change' WHERE id=$1",
              [M4B_OWNER],
            );
            await other.query('COMMIT');
          }
          return result;
        };
      },
    });
    const observed = await inspectQuarantineInventory(interleaved);
    expect(changed).toBe(true);
    expect(observed).toEqual(before);
    expect(await inspectQuarantineInventory(f.appRoot)).not.toEqual(before);
  });
  test('INSTALL assessment requires complete current witnessed SEAL and never authorizes adoption', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await expect(f.coordinator.assessInstall(p)).rejects.toBeDefined();
    await f.coordinator.beginSeal(p);
    await f.coordinator.applySeal(p);
    await expect(f.coordinator.assessInstall(p)).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
    });
    await f.coordinator.seal(p);
    const before = await f.reader.snapshot();
    const a = await f.coordinator.assessInstall(p);
    expect(a).toMatchObject({
      status: 'BLOCKED_EXTERNAL_TRUST',
      installAuthorized: false,
      importBindingAuthorized: false,
      sealIntentId: p.intentId,
    });
    expect(Object.isFrozen(a.evidence)).toBe(true);
    expect(await f.reader.snapshot()).toEqual(before);
    expect(() => f.coordinator.install()).toThrow('INSTALL_ISOLATION_REQUIRED');
    expect(() => f.coordinator.importGeneration()).toThrow(
      'INSTALL_ISOLATION_REQUIRED',
    );
    await expect(
      f.coordinator.assessInstall({ ...p, coordinatorId: randomUUID() }),
    ).rejects.toBeDefined();
  });
  test('INSTALL assessment refuses unavailable independent checkpoint and changed source evidence', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.seal(p);
    const bad = new IsolatedHighWater(
      f.w.config('reader', randomUUID()),
      'synthetic-m4e-generation-tests',
    );
    const c = new IsolatedGenerationCoordinator(
      f.authority('operator', undefined, bad),
      f.application,
      'synthetic-m4e-generation-tests',
    );
    await expect(c.assessInstall(p)).rejects.toMatchObject({
      code: 'HIGH_WATER_REQUIRED',
    });
    await f.appRoot.query(
      "UPDATE lc_app.users SET name='changed-sealed-inventory' WHERE id=$1",
      [M4B_OWNER],
    );
    await expect(f.coordinator.assessInstall(p)).rejects.toMatchObject({
      code: 'INCONSISTENT_EVIDENCE',
    });
  });
  test('quarantine inventory includes immutable and schema evidence; active source cannot masquerade as candidate', async () => {
    const a = await inspectQuarantineInventory(f.appRoot);
    expect(a.tables.some((t) => t.name === 'lc_app.progress_resets')).toBe(
      true,
    );
    expect(
      a.tables.some((t) => t.name === 'lc_meta.generation_migrations'),
    ).toBe(true);
    await expect(
      verifyQuarantineCandidate(
        f.appRoot,
        'lc_import_test_' + randomUUID().replaceAll('-', ''),
        randomUUID(),
        a,
      ),
    ).rejects.toMatchObject({ category: 'IDENTITY' });
    await f.appRoot.query(
      "UPDATE lc_app.users SET name='changed-synthetic-row' WHERE id=$1",
      [M4B_OWNER],
    );
    const b = await inspectQuarantineInventory(f.appRoot);
    expect(b.catalogSha256).toBe(a.catalogSha256);
    expect(b.tables.find((t) => t.name === 'lc_app.users')?.sha256).not.toBe(
      a.tables.find((t) => t.name === 'lc_app.users')?.sha256,
    );
    await f.appRoot.query('CREATE TABLE public.untrusted_import(id int)');
    await expect(inspectQuarantineInventory(f.appRoot)).rejects.toMatchObject({
      category: 'SCHEMA_MISMATCH',
    });
  });
  test('actual independent checkpoint requires pinned floor, matching scope and exact authority state', async () => {
    const before = await f.reader.snapshot();
    const missing = new IsolatedHighWater(
      f.w.config('reader', randomUUID()),
      'synthetic-m4e-generation-tests',
    );
    const denied = f.authority('reader', undefined, missing);
    await expect(denied.snapshot()).rejects.toMatchObject({
      code: 'HIGH_WATER_REQUIRED',
    });
    const p = await f.resume.plan();
    await f.resume.begin(p);
    await expect(f.reader.snapshot()).rejects.toMatchObject({
      code: 'HIGH_WATER_CONFLICT',
    });
    await f.operator.reconcileHighWater();
    await f.coordinator.control(p);
    expect((await f.reader.snapshot()).revision).not.toBe(before.revision);
  });
  test('SEAL preserves already-closed source and immutable domain data under issued B', async () => {
    const s = await f.allocateFixture(),
      p = await f.coordinator.planSeal(),
      c = await f.coordinator.seal(p);
    expect(c.phase).toBe('COMPLETE');
    expect((await f.reader.snapshot()).mode).toBe('MAINTENANCE');
    const app = await f.appRoot.query<{
      data_timeline_id: string;
      control_version: string;
      write_state: string;
    }>(
      'SELECT data_timeline_id,control_version,write_state FROM lc_app.application_timeline_control',
    );
    expect(app.rows[0]).toMatchObject({
      data_timeline_id: p.sourceTimelineId,
      control_version: p.expectedControlVersion,
      write_state: 'CLOSED',
    });
    expect(p.dataTimelineId).toBe(s.timeline_id);
    expect(p.sourceTimelineId).not.toBe(p.dataTimelineId);
    expect((await f.coordinator.recoverSeal(p)).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
    await f.coordinator.seal(p);
    await expect(
      f.appRoot.query('DELETE FROM lc_app.source_seals'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      f.w.root.query('DELETE FROM timeline_authority.checkpoints'),
    ).rejects.toMatchObject({ code: '42501' });
  });
  test('stale and competing SEAL identity, malformed metadata and unsupported INSTALL/import refuse', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.beginSeal(p);
    await expect(
      f.coordinator.beginSeal(
        captureSealPlan({ ...p, intentId: randomUUID() }),
      ),
    ).rejects.toMatchObject({ code: 'COORDINATION_CONFLICT' });
    expect(() =>
      captureSealPlan({ ...p, sourceGeneration: p.generation }),
    ).toThrow();
    expect(() => captureSealPlan({ ...p, sourceState: null })).toThrow();
    expect(() => f.coordinator.install()).toThrow('INSTALL_ISOLATION_REQUIRED');
    expect(() => f.coordinator.importGeneration()).toThrow(
      'INSTALL_ISOLATION_REQUIRED',
    );
    await f.coordinator.seal(p);
  });
  test('discovery resumes same SEAL through durable delivery fencing and keeps B closed to business', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.beginSeal(p);
    await f.coordinator.applySeal(p);
    expect((await f.coordinator.recoverPending()).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
    await expect(
      f.repositories.transactions.admit(M4B_OWNER),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
  });
  test('old delivery cannot finalize SEAL after a competing recovery worker', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.beginSeal(p);
    const token = await f.operator.recoveryStart(
        p.intentId,
        randomUUID(),
        randomUUID(),
      ),
      old = f.operator.usingDelivery(token);
    try {
      const c = new IsolatedGenerationCoordinator(
        old,
        f.application,
        'synthetic-m4e-generation-tests',
      );
      await c.applySeal(p);
      await c.recordSeal(p, 2);
      await c.recordSeal(p, 3);
      expect((await f.coordinator.recoverPending()).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      await expect(c.completeSeal(p)).rejects.toMatchObject({
        code: 'STALE_RECOVERY_WORKER',
      });
    } finally {
      await old.close();
    }
  });
  test('roles and profile prevent bypassing the external witness or private SEAL progression', async () => {
    expect(
      () =>
        new IsolatedAuthority(
          f.authorityConfig(),
          'synthetic-m4b-tests',
          'm4e-generation',
        ),
    ).toThrow();
    await f.allocateFixture();
    const p = await f.coordinator.planSeal(),
      op = await f.authorityClient('operator');
    await expect(
      op.query('SELECT timeline_authority.m4e_seal($1,$2,$3,$4)', [
        JSON.stringify(p),
        'begin',
        null,
        null,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    const read = await f.w.client('reader');
    await expect(
      read.query('SELECT timeline_authority.append_checkpoint($1,$2)', [
        '{}',
        false,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(f.witness.checkpoint(f.operator)).resolves.toBeDefined();
  });
  test('SELF-REVIEW: new checkpoint-owner functions do not inherit PUBLIC execution', async () => {
    await f.w.root.query('SET ROLE timeline_coordination_owner');
    await f.w.root.query(
      "CREATE FUNCTION timeline_authority.future_permission_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    );
    await f.w.root.query('RESET ROLE');
    const reader = await f.w.client('reader');
    await expect(
      reader.query('SELECT timeline_authority.future_permission_probe()'),
    ).rejects.toMatchObject({ code: '42501' });
  });
  test('SELF-REVIEW: control dispatch never evaluates input accessors or discloses thrown data', async () => {
    let calls = 0;
    const hostile = Object.defineProperty({}, 'kind', {
      get() {
        calls++;
        throw Error('synthetic-sensitive-detail');
      },
    });
    await expect(f.coordinator.control(hostile as never)).rejects.toMatchObject(
      { code: 'INVALID_COORDINATION_PLAN' },
    );
    expect(calls).toBe(0);
  });
  test('SELF-REVIEW: contradictory authority evidence requires intervention, not repeated pending', async () => {
    await f.allocateFixture();
    await f.coordinator.beginSeal(await f.coordinator.planSeal());
    await f.authorityRoot.query(
      "UPDATE timeline_authority.state SET application_storage_identity='synthetic-corruption'",
    );
    expect((await f.coordinator.recoverPending()).outcome).toBe(
      'INCONSISTENT_MANUAL_INTERVENTION',
    );
  });
  test('SELF-REVIEW: discovery repairs a committed SEAL whose completion checkpoint is missing', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.beginSeal(p);
    await f.coordinator.applySeal(p);
    await f.coordinator.recordSeal(p, 2);
    await f.coordinator.recordSeal(p, 3);
    await f.operator.sealMutation(p, 'complete');
    await expect(f.reader.snapshot()).rejects.toMatchObject({
      code: 'HIGH_WATER_CONFLICT',
    });
    expect((await f.coordinator.recoverPending()).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
    expect((await f.reader.snapshot()).mode).toBe('MAINTENANCE');
  });
  test.each(['authority', 'application', 'checkpoint'])(
    'uncertain %s SEAL commit resolves through real durable evidence',
    async (store) => {
      await f.allocateFixture();
      const p = await f.coordinator.planSeal(),
        proxy = new CommitBoundaryProxy(
          store === 'application'
            ? 'app-postgres'
            : store === 'checkpoint'
              ? 'witness-postgres'
              : 'authority-postgres',
          'drop-after-commit',
        ),
        port = await proxy.listen();
      try {
        const anchor =
          store === 'checkpoint'
            ? new IsolatedHighWater(
                f.w.config('operator', p.checkpointId, port),
                'synthetic-m4e-generation-tests',
              )
            : f.witness;
        const auth =
          store === 'authority'
            ? f.authority('operator', port)
            : store === 'checkpoint'
              ? f.authority('operator', undefined, anchor)
              : f.operator;
        const c = new IsolatedGenerationCoordinator(
          auth,
          store === 'application'
            ? f.database('operator', port)
            : f.application,
          'synthetic-m4e-generation-tests',
        );
        if (store === 'application') {
          await f.coordinator.beginSeal(p);
          proxy.armOnQuery('m4e_apply_seal');
          await expect(c.applySeal(p)).rejects.toMatchObject({
            category: 'UNKNOWN_COMMIT',
          });
        } else {
          if (store === 'checkpoint') proxy.armOnQuery('append_checkpoint');
          else proxy.arm();
          await expect(c.beginSeal(p)).rejects.toMatchObject({
            category: 'UNKNOWN_COMMIT',
          });
        }
        await proxy.reached;
        expect((await f.coordinator.recoverPending()).outcome).toBe(
          'VERIFIED_COMMITTED',
        );
        expect((await f.coordinator.recoverSeal(p)).outcome).toBe(
          'VERIFIED_COMMITTED',
        );
      } finally {
        await proxy.close();
      }
    },
  );
  test('unavailable checkpoint fails before business writes and keeps connections bounded', async () => {
    await f.coordinator.control(await f.resume.plan());
    const proxy = new CommitBoundaryProxy(
        'witness-postgres',
        'drop-after-commit',
      ),
      port = await proxy.listen();
    await proxy.close();
    const failed = new IsolatedHighWater(
        f.w.config('reader', (await f.reader.snapshot()).last_event, port),
        'synthetic-m4e-generation-tests',
      ),
      reader = f.authority('reader', undefined, failed),
      r = createIsolatedWriteRepositories(
        f.database(),
        reader,
        'synthetic-m4b-tests',
        'm4e-generation',
      );
    await expect(r.transactions.admit(M4B_OWNER)).rejects.toMatchObject({
      category: 'CONNECTION',
    });
  });
  test('app lock timeout retains pending SEAL with no partial receipt', async () => {
    await f.allocateFixture();
    const p = await f.coordinator.planSeal();
    await f.coordinator.beginSeal(p);
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      'SELECT singleton FROM lc_app.application_timeline_control FOR UPDATE',
    );
    try {
      await expect(f.coordinator.applySeal(p)).rejects.toMatchObject({
        category: 'TIMEOUT',
      });
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    expect((await f.operator.sealInspect(p))?.phase).toBe('PREPARED');
    expect((await f.coordinator.recoverPending()).outcome).toBe(
      'VERIFIED_COMMITTED',
    );
  });
  async function worker(action: 'recover' | 'claim' | 'applied' | 'stale') {
    const s = await f.reader.snapshot();
    return startCoordinationWorker(
      {
        appName: f.appName,
        authorityName: f.authorityName,
        appDatabaseInstanceId: f.appIdentity.databaseInstanceId,
        witnessName: f.w.database,
        witnessIdentity: f.w.identity,
        checkpointId: s.last_event,
        action,
      },
      'generation',
    );
  }
  test('two separate processes discover and compete for one witnessed SEAL', async () => {
    await f.allocateFixture();
    await f.coordinator.beginSeal(await f.coordinator.planSeal());
    await f.application.close();
    const a = await worker('recover'),
      b = await worker('recover');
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
  test('paused stale process cannot finalize after a newer recovery delivery', async () => {
    await f.allocateFixture();
    await f.coordinator.beginSeal(await f.coordinator.planSeal());
    const a = await worker('stale');
    try {
      await a.wait('PAUSED');
      expect((await f.coordinator.recoverPending()).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      a.child.send({ event: 'GO' });
      expect((await a.wait('ERROR')).code).toBe('STALE_RECOVERY_WORKER');
    } finally {
      await stopCoordinationWorker(a.child);
    }
  });
  test.each(['claim', 'applied'] as const)(
    'SIGKILL after %s; another process recovers durable SEAL',
    async (action) => {
      await f.allocateFixture();
      await f.coordinator.beginSeal(await f.coordinator.planSeal());
      const a = await worker(action);
      try {
        await a.wait('PAUSED');
        await stopCoordinationWorker(a.child);
        const b = await worker('recover');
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
    },
  );
});
