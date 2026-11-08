import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, createConnection, type Socket } from 'node:net';
import { Client } from 'pg';
import { sha256 } from './pg-schema';
import { createGenerationFixture } from './generation-test-support';
import { IsolatedHighWater } from './isolated-high-water';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { fixturePassword, M4B_OWNER } from './coordination-test-support';
import { IDENTITY_V4 } from './pg-config';
import {
  inspectQuarantineInventory,
  verifyQuarantineCandidate,
} from './quarantine-import.test-support';
import {
  coordinationError,
  IsolatedCoordinationError,
} from './isolated-coordination-contract';
class EndpointProxy {
  private sockets = new Set<Socket>();
  private server = createServer((d) => {
    const u = createConnection({ host: this.host, port: 5432 });
    this.sockets.add(d);
    this.sockets.add(u);
    const close = () => {
      d.destroy();
      u.destroy();
      this.sockets.delete(d);
      this.sockets.delete(u);
    };
    d.on('error', close);
    u.on('error', close);
    d.on('close', close);
    u.on('close', close);
    d.pipe(u);
    u.pipe(d);
  });
  constructor(
    private host: 'restored-app' | 'restored-authority' | 'app-postgres',
  ) {}
  redirect(host: 'restored-app') {
    this.host = host;
    for (const s of this.sockets) s.destroy();
  }
  async listen() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    const a = this.server.address();
    if (!a || typeof a === 'string') throw Error('PROXY');
    return a.port;
  }
  async close() {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}
async function main() {
  const runId = process.argv[2];
  if (!IDENTITY_V4.test(runId)) throw Error('INVALID_RUN');
  const quarantineImport = process.argv[3] === 'm4f-quarantine';
  if (process.argv[3] && !quarantineImport) throw Error('INVALID_PROFILE');
  const emit = (name: string, value: Record<string, unknown> = {}) =>
    writeFileSync(
      '/evidence/' + name,
      JSON.stringify({ runId, ...value }, null, 2) + '\n',
      { flag: 'wx' },
    );
  async function wait(name: string) {
    const p = '/evidence/' + name,
      end = Date.now() + 180000;
    while (!existsSync(p)) {
      if (Date.now() > end) throw Error('HOST_BARRIER_TIMEOUT');
      await new Promise((r) => setTimeout(r, 25));
    }
    const r = JSON.parse(readFileSync(p, 'utf8').replace(/^\ufeff/, '')) as {
      runId: string;
    };
    if (r.runId !== runId) throw Error('WRONG_HOST_BARRIER');
  }
  const f = await createGenerationFixture(),
    proxies: EndpointProxy[] = [],
    clients: Client[] = [];
  try {
    const p = await f.resume.plan();
    await f.coordinator.control(p);
    const writerProxy = new EndpointProxy('app-postgres');
    proxies.push(writerProxy);
    const writerPort = await writerProxy.listen(),
      writerDb = f.database('runtime', writerPort);
    const A = await f.reader.snapshot(),
      r = createIsolatedWriteRepositories(
        writerDb,
        f.reader,
        'synthetic-m4b-tests',
        'm4e-generation',
      ),
      admission = await r.transactions.admit(M4B_OWNER);
    await r.transactions.run(admission, async (tx) => {
      await r.profile(tx, { name: 'physical-before-backup' });
      await r.reset(tx, 0, 'physical-reset-0001');
    });
    const control = (
      await f.appRoot.query<{ control_version: string }>(
        'SELECT control_version FROM lc_app.application_timeline_control',
      )
    ).rows[0];
    const appSystem = (
        await f.appRoot.query<{ id: string }>(
          'SELECT system_identifier::text AS id FROM pg_control_system()',
        )
      ).rows[0].id,
      authoritySystem = (
        await f.authorityRoot.query<{ id: string }>(
          'SELECT system_identifier::text AS id FROM pg_control_system()',
        )
      ).rows[0].id;
    emit('backup-ready.json', {
      appName: f.appName,
      authorityName: f.authorityName,
      appSystem,
      authoritySystem,
      witnessName: f.w.database,
    });
    console.log('M4E_PHYSICAL_BACKUP_READY');
    await wait('backup-done.json');
    await r.transactions.run(admission, (tx) =>
      r.profile(tx, { name: 'physical-after-backup' }),
    );
    await f.coordinator.control(await f.plan());
    const B = await f.allocateFixture();
    const witnessReader = new IsolatedHighWater(
        f.w.config('reader', B.last_event),
        'synthetic-m4e-generation-tests',
      ),
      witnessOperator = new IsolatedHighWater(
        f.w.config('operator', B.last_event),
        'synthetic-m4e-generation-tests',
      ),
      reader = f.authority('reader', undefined, witnessReader),
      operator = f.authority('operator', undefined, witnessOperator);
    const prefix = (
      await f.authorityRoot.query<{ digest: string }>(
        "SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(a) ORDER BY revision)::text,'UTF8')),'hex') AS digest FROM timeline_authority.audit a WHERE revision<=$1",
        [B.revision],
      )
    ).rows[0].digest;
    emit('high-water.json', {
      authorityDatabase: f.authorityName,
      witnessDatabase: f.w.database,
      witnessIdentity: f.w.identity,
      minimumCheckpointId: B.last_event,
      generation: B.generation,
      revision: B.revision,
      timelineId: B.timeline_id,
    });
    emit('advance-ready.json');
    console.log('M4E_PHYSICAL_ADVANCED_B');
    await wait('restore-done.json');
    async function restored(
      host: 'restored-app' | 'restored-authority',
      store: 'application' | 'authority',
    ) {
      const end = Date.now() + 30000;
      for (;;) {
        const c = new Client({
          host,
          user:
            store === 'application'
              ? 'lc_app_bootstrap'
              : 'lc_m4b_authority_bootstrap',
          password: fixturePassword(
            store === 'application' ? 'admin' : 'authority-admin',
          ),
          database: store === 'application' ? f.appName : f.authorityName,
          connectionTimeoutMillis: 500,
          statement_timeout: 5000,
          options: '-c search_path=pg_catalog -c timezone=UTC',
        });
        c.on('error', () => undefined);
        try {
          await c.connect();
          clients.push(c);
          return c;
        } catch {
          await c.end().catch(() => undefined);
          if (Date.now() > end) throw Error('RESTORED_SERVER_UNAVAILABLE');
          await new Promise((r) => setTimeout(r, 50));
        }
      }
    }
    const restoredApp = await restored('restored-app', 'application'),
      restoredAuthority = await restored('restored-authority', 'authority');
    const restoredAppSystem = (
        await restoredApp.query<{ id: string }>(
          'SELECT system_identifier::text AS id FROM pg_control_system()',
        )
      ).rows[0].id,
      restoredAuthoritySystem = (
        await restoredAuthority.query<{ id: string }>(
          'SELECT system_identifier::text AS id FROM pg_control_system()',
        )
      ).rows[0].id;
    if (
      restoredAppSystem !== appSystem ||
      restoredAuthoritySystem !== authoritySystem ||
      appSystem === authoritySystem
    )
      throw Error('PHYSICAL_SYSTEM_ID_MISMATCH');
    const user = (
      await restoredApp.query<{ name: string; progress_epoch: string }>(
        'SELECT name,progress_epoch FROM lc_app.users WHERE id=$1',
        [M4B_OWNER],
      )
    ).rows[0];
    if (user.name !== 'physical-before-backup' || user.progress_epoch !== '1')
      throw Error('OLDER_APPLICATION_IMAGE_NOT_RESTORED');
    const original = await reader.snapshot();
    if (
      original.generation !== B.generation ||
      original.revision !== B.revision ||
      original.last_event !== B.last_event
    )
      throw Error('ORIGINAL_AUTHORITY_CHANGED_DURING_APP_RESTORE');
    const appProxy = new EndpointProxy('restored-app'),
      authProxy = new EndpointProxy('restored-authority');
    proxies.push(appProxy, authProxy);
    const appPort = await appProxy.listen(),
      authPort = await authProxy.listen(),
      oldAuthority = f.authority('reader', authPort, witnessReader);
    let coherentRollbackRejected = false;
    try {
      await oldAuthority.snapshot();
    } catch (e) {
      coherentRollbackRejected =
        e instanceof IsolatedCoordinationError &&
        e.code === 'HIGH_WATER_CONFLICT';
    }
    if (!coherentRollbackRejected)
      throw Error('COHERENT_OLD_AUTHORITY_ACCEPTED');
    const runtime = new Client({
      host: 'restored-app',
      user: 'lc_app_runtime',
      password: fixturePassword('runtime'),
      database: f.appName,
      connectionTimeoutMillis: 500,
      statement_timeout: 5000,
    });
    runtime.on('error', () => undefined);
    clients.push(runtime);
    await runtime.connect();
    await runtime.query('BEGIN');
    await runtime.query(
      'SELECT lc_app.m4c_touch_fence($1::jsonb,$2,$3,$4::jsonb)',
      [
        JSON.stringify({
          dataTimelineId: A.timeline_id,
          authorityGeneration: A.generation,
          authorityRevision: A.revision,
          controlVersion: control.control_version,
          storageIdentity: f.appIdentity.storageIdentity,
          databaseInstanceId: f.appIdentity.databaseInstanceId,
        }),
        A.environment,
        A.storage_identity,
        JSON.stringify(A.resume_admission),
      ],
    );
    await runtime.query('ROLLBACK');
    writerProxy.redirect('restored-app');
    let cachedAdmissionRejected = false;
    try {
      await r.transactions.run(admission, (tx) =>
        r.profile(tx, { name: 'stale-after-restore' }),
      );
    } catch (e) {
      cachedAdmissionRejected =
        e instanceof IsolatedCoordinationError &&
        ['AUTHORITY_CLOSED', 'HIGH_WATER_CONFLICT'].includes(e.code);
    }
    if (!cachedAdmissionRejected)
      throw Error('CACHED_RESTORED_WRITER_ACCEPTED');
    const copied = createIsolatedWriteRepositories(
      f.database('runtime', appPort),
      reader,
      'synthetic-m4b-tests',
      'm4e-generation',
    );
    let supportedWriteRejected = false;
    try {
      await copied.transactions.admit(M4B_OWNER);
    } catch (e) {
      supportedWriteRejected =
        e instanceof IsolatedCoordinationError && e.code === 'AUTHORITY_CLOSED';
    }
    if (!supportedWriteRejected)
      throw Error('SUPPORTED_RESTORED_WRITER_ACCEPTED');
    const seal = new IsolatedGenerationCoordinator(
        operator,
        f.database('operator', appPort),
        'synthetic-m4e-generation-tests',
      ),
      plan = await seal.planSeal();
    await seal.beginSeal(plan);
    await seal.applySeal(plan);
    emit('restart-ready.json', {
      plan,
      sourceTimelineId: plan.sourceTimelineId,
      targetTimelineId: plan.dataTimelineId,
    });
    console.log('M4E_PHYSICAL_RESTART_READY');
    await wait('restart-done.json');
    const outcome = await seal.recoverPending();
    if (outcome.outcome !== 'VERIFIED_COMMITTED')
      throw Error('SEAL_RESTART_RECOVERY_FAILED');
    const finalApp = await restored('restored-app', 'application');
    const c = (
      await finalApp.query<{
        data_timeline_id: string;
        write_state: string;
        control_version: string;
      }>(
        'SELECT data_timeline_id,write_state,control_version FROM lc_app.application_timeline_control',
      )
    ).rows[0];
    if (
      c.data_timeline_id !== A.timeline_id ||
      c.write_state !== 'CLOSED' ||
      c.control_version !==
        (BigInt(plan.expectedControlVersion) + 1n).toString()
    )
      throw Error('SEAL_CHANGED_SOURCE_LINEAGE');
    const receipts = (
      await finalApp.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM lc_app.progress_resets WHERE user_id=$1 AND operation_id='physical-reset-0001'",
        [M4B_OWNER],
      )
    ).rows[0].n;
    if (receipts !== 1) throw Error('IMMUTABLE_RECEIPT_LOST');
    const originalAuthorityAfterRestart = await f.authorityClient('admin');
    const afterPrefix = (
      await originalAuthorityAfterRestart.query<{ digest: string }>(
        "SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(a) ORDER BY revision)::text,'UTF8')),'hex') AS digest FROM timeline_authority.audit a WHERE revision<=$1",
        [B.revision],
      )
    ).rows[0].digest;
    if (prefix !== afterPrefix)
      throw Error('ORIGINAL_AUTHORITY_EVIDENCE_CHANGED');
    let installBlocked = false;
    try {
      seal.install();
    } catch (e) {
      installBlocked =
        e instanceof IsolatedCoordinationError &&
        e.code === 'INSTALL_ISOLATION_REQUIRED';
    }
    if (!installBlocked) throw Error('UNSUPPORTED_INSTALL_ALLOWED');
    let quarantineResult: Record<string, unknown> = { run: false };
    if (quarantineImport) {
      const assessment = await seal.assessInstall(plan);
      const inventory = await inspectQuarantineInventory(finalApp);
      emit('import-ready.json', { assessment, inventory, source: f.appName });
      await wait('import-done.json');
      const imported = JSON.parse(
        readFileSync('/evidence/import-done.json', 'utf8').replace(
          /^\ufeff/,
          '',
        ),
      ) as {
        runId: string;
        source: string;
        target: string;
        restartedTarget: string;
        dumpSha256: string;
        interruptedTransactionRolledBack: boolean;
        blindDuplicateRejected: boolean;
        corruptArtifactRejected: boolean;
        installAuthorized: boolean;
        importBindingAuthorized: boolean;
      };
      if (
        imported.source !== f.appName ||
        !/^[a-f0-9]{64}$/.test(imported.dumpSha256) ||
        sha256(readFileSync('/evidence/native-candidate.sql')) !==
          imported.dumpSha256 ||
        !readFileSync('/evidence/producer.sha256', 'utf8').startsWith(
          imported.dumpSha256 + '  /tmp/m4f-import-',
        ) ||
        imported.interruptedTransactionRolledBack !== true ||
        imported.blindDuplicateRejected !== true ||
        imported.corruptArtifactRejected !== true ||
        imported.installAuthorized !== false ||
        imported.importBindingAuthorized !== false
      )
        throw Error('INVALID_IMPORT_MANIFEST');
      const checked: Awaited<ReturnType<typeof verifyQuarantineCandidate>>[] =
        [];
      for (const database of [imported.target, imported.restartedTarget]) {
        if (!/^lc_import_test_[a-f0-9]{32}$/.test(database))
          throw Error('INVALID_QUARANTINE');
        const candidate = new Client({
          host: 'restored-app',
          user: 'lc_app_bootstrap',
          password: fixturePassword('admin'),
          database,
          connectionTimeoutMillis: 500,
          statement_timeout: 5000,
        });
        candidate.on('error', () => undefined);
        clients.push(candidate);
        await candidate.connect();
        const deniedRuntime = new Client({
          host: 'restored-app',
          user: 'lc_app_runtime',
          password: fixturePassword('runtime'),
          database,
          connectionTimeoutMillis: 500,
        });
        deniedRuntime.on('error', () => undefined);
        let deniedConnection = false;
        try {
          await deniedRuntime.connect();
        } catch (error) {
          deniedConnection = (error as { code?: string }).code === '42501';
        } finally {
          await deniedRuntime.end().catch(() => undefined);
        }
        if (!deniedConnection) throw Error('QUARANTINE_RUNTIME_CONNECTED');
        checked.push(
          await verifyQuarantineCandidate(
            candidate,
            database,
            runId,
            inventory,
          ),
        );
        // Same artifact replay is observation, never another destructive restore.
        await verifyQuarantineCandidate(candidate, database, runId, inventory);
        await candidate.query('BEGIN');
        try {
          await candidate.query('DELETE FROM lc_app.progress_resets');
          throw Error('IMMUTABLE_IMPORTED_EVIDENCE_MUTABLE');
        } catch (error) {
          if ((error as { code?: string }).code !== '42501') throw error;
        } finally {
          await candidate.query('ROLLBACK');
        }
        // Candidate data alteration cannot be hidden by identical schema/counts.
        await candidate.query(
          "UPDATE lc_app.users SET name='synthetic-import-corruption' WHERE id=$1",
          [M4B_OWNER],
        );
        let rejected = false;
        try {
          await verifyQuarantineCandidate(
            candidate,
            database,
            runId,
            inventory,
          );
        } catch (error) {
          rejected = coordinationError(error).category === 'SCHEMA_MISMATCH';
        }
        if (!rejected) throw Error('CHANGED_IMPORT_ACCEPTED');
      }
      const after = await seal.assessInstall(plan);
      if (JSON.stringify(after) !== JSON.stringify(assessment))
        throw Error('AUTHORIZATION_CHANGED_DURING_IMPORT');
      if (
        JSON.stringify(await inspectQuarantineInventory(finalApp)) !==
        JSON.stringify(inventory)
      )
        throw Error('SOURCE_CHANGED_DURING_IMPORT');
      quarantineResult = {
        run: true,
        checked,
        assessment,
        artifactSha256: imported.dumpSha256,
        interruptedImportRollbackVerified: true,
        replayVerified: true,
        immutableImportedEvidenceVerified: true,
        changedCandidateRejected: true,
        sourceUnchanged: true,
      };
    }
    emit('result.json', {
      accepted: true,
      physicalApplicationRestore: true,
      physicalOlderAuthorityCopy: true,
      sourceSystemIdentifiersPreserved: true,
      independentCheckpointPreserved: true,
      coherentAuthorityRollbackRejected: true,
      localSqlGuardAloneAcceptsHistoricalState: true,
      supportedWriterRejected: true,
      cachedAdmissionRejectedAfterPhysicalRestore: true,
      sourceSealRecoveredAfterServerRestart: true,
      independentAuthorityAndCheckpointRestartVerified: true,
      sourceLineageRetained: true,
      immutableReceiptPreserved: true,
      originalAuthorityAuditPrefixPreserved: true,
      installBlocked: true,
      generationImportAuthorized: false,
      quarantineImport: quarantineResult,
    });
    console.log('M4E_PHYSICAL_PASS');
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => undefined)));
    await Promise.all(proxies.map((p) => p.close()));
    await f.dispose();
  }
}
if (require.main === module)
  void main().catch((error: unknown) => {
    console.error(coordinationError(error).message);
    process.exitCode = 1;
  });
