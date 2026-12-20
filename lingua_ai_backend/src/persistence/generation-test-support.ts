import { Client } from 'pg';
import {
  FixtureDatabases,
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';
import { randomUUID } from 'node:crypto';
import { createRecoveryFixture } from './recovery-test-support';
import { fixturePassword } from './coordination-test-support';
import { witnessConfig, IsolatedHighWater } from './isolated-high-water';
import { migrateIsolatedGeneration } from './generation-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { captureClosePlan } from './isolated-coordination-contract';
export async function provisionWitnessBase(
  authorityDatabase: string,
  checkpointId: string,
) {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    !/^lc_authority_test_[a-f0-9]{32}$/.test(authorityDatabase)
  )
    throw Error('DISPOSABLE_REQUIRED');
  const clients: Client[] = [],
    identity = randomUUID();
  const databases = new FixtureDatabases();
  const dispose = () =>
    reportFixtureCleanup(
      () =>
        closeFixtureResources(clients.splice(0).map((client) => client.end())),
      () => databases.dispose(),
    );
  let database: string;
  async function client(role: 'admin' | 'reader' | 'operator', db = database) {
    const c = new Client({
      host: 'witness-postgres',
      user: role === 'admin' ? 'lc_m4e_witness_bootstrap' : 'timeline_' + role,
      password: fixturePassword('authority-' + role),
      database: db,
      connectionTimeoutMillis: 1000,
      statement_timeout: 10000,
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    c.on('error', () => undefined);
    clients.push(c);
    await c.connect();
    return c;
  }
  try {
    const admin = await client('admin', 'lc_witness_m4e');
    database = await databases.create(admin);
    await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    await admin.query(
      `GRANT CONNECT ON DATABASE ${database} TO timeline_reader,timeline_operator`,
    );
    await admin.query(
      `COMMENT ON DATABASE ${database} IS '${JSON.stringify({ purpose: 'language-coach-independent-checkpoint', database, identity })}'`,
    );
    const root = await client('admin');
    await root.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await root.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE timeline_coordination_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    );
    const config = (
      role: 'reader' | 'operator' = 'reader',
      minimum = checkpointId,
      port?: number,
    ) => {
      const u = new URL('postgresql://witness-postgres/' + database);
      u.username = 'timeline_' + role;
      u.password = fixturePassword('authority-' + role);
      if (port) {
        u.hostname = '127.0.0.1';
        u.port = String(port);
      }
      return witnessConfig(
        u.toString(),
        identity,
        authorityDatabase,
        minimum,
        'synthetic-m4e-generation-tests',
      );
    };
    return {
      database,
      identity,
      root,
      client,
      config,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
export async function createGenerationFixture(storage?: 'isolated-wp2-only') {
  const f = await createRecoveryFixture(storage),
    resources: IsolatedAuthority[] = [];
  let witnessBase: Awaited<ReturnType<typeof provisionWitnessBase>> | undefined;
  try {
    const initial = await f.operator.snapshot();
    const w = await provisionWitnessBase(f.authorityName, initial.last_event);
    witnessBase = w;
    await f.disconnect();
    const appRoot = await f.appClient('admin'),
      appMigrator = await f.appClient('migrator'),
      authorityRoot = await f.authorityClient('admin');
    await migrateIsolatedGeneration(
      w.root,
      'witness',
      w.config(),
      'synthetic-m4e-generation-tests',
    );
    await migrateIsolatedGeneration(
      appMigrator,
      'application',
      f.appConfig('migrator'),
      'synthetic-m4e-generation-tests',
    );
    await migrateIsolatedGeneration(
      authorityRoot,
      'authority',
      f.authorityConfig(),
      'synthetic-m4e-generation-tests',
    );
    const witness = new IsolatedHighWater(
        w.config('operator'),
        'synthetic-m4e-generation-tests',
      ),
      readerWitness = new IsolatedHighWater(
        w.config(),
        'synthetic-m4e-generation-tests',
      );
    function authority(
      role: 'reader' | 'operator' = 'reader',
      port?: number,
      anchor = role === 'reader' ? readerWitness : witness,
    ) {
      const a = new IsolatedAuthority(
        f.authorityConfig(role, port),
        'synthetic-m4b-tests',
        'm4e-generation',
        anchor,
      );
      resources.push(a);
      return a;
    }
    const reader = authority(),
      operator = authority('operator');
    await witness.checkpoint(operator);
    const app = f.database('operator');
    const coordinator = new IsolatedGenerationCoordinator(
      operator,
      app,
      'synthetic-m4e-generation-tests',
    );
    const resume = new IsolatedResumeCoordinator(
      operator,
      app,
      'synthetic-m4c-resume-tests',
      'm4e-generation',
    );
    return {
      ...f,
      appRoot,
      appMigrator,
      authorityRoot,
      w,
      witness,
      readerWitness,
      reader,
      operator,
      authority,
      coordinator,
      resume,
      application: app,
      repositories: createIsolatedWriteRepositories(
        f.database(),
        reader,
        'synthetic-m4b-tests',
        'm4e-generation',
      ),
      plan: async () => {
        const s = await reader.snapshot(),
          c = await appRoot.query<{ control_version: string }>(
            'SELECT control_version FROM lc_app.application_timeline_control',
          );
        return captureClosePlan({
          ...f.source,
          intentId: randomUUID(),
          coordinatorId: randomUUID(),
          appEventId: randomUUID(),
          expectedRevision: s.revision,
          expectedControlVersion: c.rows[0].control_version,
        });
      },
      allocateFixture: async () => {
        const s = await reader.snapshot();
        if (s.mode !== 'CLOSED' || s.pending_intent_count !== '0')
          throw Error('CLOSED_REQUIRED');
        let revision = Number(s.revision);
        const target = randomUUID();
        for (const action of ['maintenance', 'allocate'])
          await authorityRoot.query(
            'SELECT timeline_authority.transition($1::jsonb)',
            [
              JSON.stringify({
                action,
                environment: s.environment,
                storageIdentity: s.storage_identity,
                timelineId: action === 'maintenance' ? s.timeline_id : target,
                eventId: randomUUID(),
                expectedRevision: revision++,
                operatorReference: 'synthetic-m4e-test',
                isolationReference: 'synthetic-fixture-only',
                mongoClosedVersion: 1,
              }),
            ],
          );
        await witness.checkpoint(
          operator,
          'synthetic-fixture-generation-checkpoint',
        );
        return reader.snapshot();
      },
      dispose: () =>
        reportFixtureCleanup(
          () =>
            closeFixtureResources(resources.splice(0).map((a) => a.close())),
          f.dispose,
          w.dispose,
        ),
    };
  } catch (error) {
    await reportFixtureCleanup(
      () => closeFixtureResources(resources.splice(0).map((a) => a.close())),
      f.dispose,
      async () => witnessBase?.dispose(),
    );
    throw error;
  }
}
