// Explicit disposable fixture provisioning only. Never imported by a service.
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import {
  migrateIsolatedCoordination,
  isolatedAuthorityConfig,
} from './coordination-migrations';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { captureClosePlan } from './isolated-coordination-contract';
import { migrateMediaExclusion } from './media-exclusion-schema';

export const M4B_OWNER = '111111111111111111111111',
  M4B_OTHER = '222222222222222222222222';
export const M4B_TIMELINE = '11111111-1111-4111-8111-111111111111';
export const m4bAppIdentity = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
const confirmation = 'synthetic-m4b-tests';
export function fixturePassword(role: string) {
  const name =
    role === 'authority-admin'
      ? 'AUDIT'
      : role === 'authority-reader'
        ? 'PROBE'
        : role === 'authority-operator'
          ? 'REFERENCE'
          : role.toUpperCase();
  const value = process.env[`M3A_${name}_PASSWORD`] ?? '';
  if (!value.startsWith('synthetic-m3a-'))
    throw Error('SYNTHETIC_FIXTURE_REQUIRED');
  return value;
}
export async function provisionCoordinationBase(storage?: 'isolated-wp2-only') {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.APPLICATION_PG_ENVIRONMENT !== 'synthetic-m3a'
  )
    throw Error('EXPLICIT_DISPOSABLE_FIXTURE_REQUIRED');
  const clients: Client[] = [],
    pools: ApplicationDatabase[] = [],
    authorities: IsolatedAuthority[] = [];
  const dispose = async () => {
    await Promise.all(
      pools.splice(0).map((value) => value.close().catch(() => undefined)),
    );
    await Promise.all(
      authorities
        .splice(0)
        .map((value) => value.close().catch(() => undefined)),
    );
    await Promise.all(
      clients.splice(0).map((value) => value.end().catch(() => undefined)),
    );
  };
  try {
    const appName = 'lc_app_test_' + randomUUID().replaceAll('-', ''),
      authorityName = 'lc_authority_test_' + randomUUID().replaceAll('-', '');
    const appIdentity = { ...m4bAppIdentity, databaseInstanceId: randomUUID() };
    if (
      !/^lc_app_test_[0-9a-f]{32}$/.test(appName) ||
      !/^lc_authority_test_[0-9a-f]{32}$/.test(authorityName)
    )
      throw Error('INVALID_FIXTURE');
    async function client(
      store: 'application' | 'authority',
      role: string,
      database: string,
    ) {
      const user =
        store === 'application'
          ? 'lc_app_' + (role === 'admin' ? 'bootstrap' : role)
          : role === 'admin'
            ? 'lc_m4b_authority_bootstrap'
            : 'timeline_' + role;
      const value = new Client({
        host: store === 'application' ? 'app-postgres' : 'authority-postgres',
        user,
        password: fixturePassword(
          store === 'authority' ? 'authority-' + role : role,
        ),
        database,
        connectionTimeoutMillis: 2000,
        statement_timeout: 10000,
        application_name: 'synthetic-m4b-fixture',
        options: '-c search_path=pg_catalog -c timezone=UTC',
      });
      value.on('error', () => undefined);
      clients.push(value);
      await value.connect();
      return value;
    }
    const appAdmin = await client('application', 'admin', 'lc_app_m3a');
    await appAdmin.query(`CREATE DATABASE ${appName} OWNER lc_app_owner`);
    await appAdmin.query(`REVOKE ALL ON DATABASE ${appName} FROM PUBLIC`);
    await appAdmin.query(
      `GRANT CONNECT ON DATABASE ${appName} TO lc_app_migrator,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
    );
    const appMarker = JSON.stringify({
      purpose: 'language-coach-application-foundation',
      database: appName,
      ...appIdentity,
    });
    await appAdmin.query(`COMMENT ON DATABASE ${appName} IS '${appMarker}'`);
    const appRoot = await client('application', 'admin', appName);
    await appRoot.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    );
    function appConfig(
      role = 'runtime',
      port?: number,
      extra: NodeJS.ProcessEnv = {},
    ) {
      const url = new URL('postgresql://app-postgres/' + appName);
      url.username = 'lc_app_' + role;
      url.password = fixturePassword(role);
      if (port) {
        url.hostname = '127.0.0.1';
        url.port = String(port);
      }
      return applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_DATABASE_URL: url.toString(),
        APPLICATION_PG_ENVIRONMENT: m4bAppIdentity.environment,
        APPLICATION_PG_STORAGE_IDENTITY: m4bAppIdentity.storageIdentity,
        APPLICATION_PG_INSTANCE_ID: appIdentity.databaseInstanceId,
        ...extra,
      });
    }
    await migrateApplication(appConfig('migrator'), {
      action: 'apply-isolated-application-schema',
      reference: 'synthetic-m4b-test',
      emptyTargetApproved: true,
      closedAndIsolated: true,
    });
    const authorityAdmin = await client(
      'authority',
      'admin',
      'lc_authority_m4b',
    );
    await authorityAdmin.query(
      `CREATE DATABASE ${authorityName} OWNER lc_m4b_authority_bootstrap`,
    );
    await authorityAdmin.query(
      `REVOKE ALL ON DATABASE ${authorityName} FROM PUBLIC`,
    );
    await authorityAdmin.query(
      `GRANT CONNECT ON DATABASE ${authorityName} TO timeline_reader,timeline_operator`,
    );
    function authorityConfig(
      role: 'reader' | 'operator' = 'reader',
      port?: number,
    ) {
      const url = new URL('postgresql://authority-postgres/' + authorityName);
      url.username = 'timeline_' + role;
      url.password = fixturePassword('authority-' + role);
      if (port) {
        url.hostname = '127.0.0.1';
        url.port = String(port);
      }
      return isolatedAuthorityConfig(url.toString(), confirmation);
    }
    const aConfig = authorityConfig();
    const authorityMarker = JSON.stringify({
      purpose: 'language-coach-m4b-authority',
      database: authorityName,
      environment: aConfig.environment,
      storageIdentity: aConfig.storageIdentity,
      databaseInstanceId: aConfig.databaseInstanceId,
    });
    await authorityAdmin.query(
      `COMMENT ON DATABASE ${authorityName} IS '${authorityMarker}'`,
    );
    const authorityRoot = await client('authority', 'admin', authorityName);
    await authorityRoot.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await authorityRoot.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE timeline_coordination_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    );
    await authorityRoot.query(
      readFileSync(
        '/workspace/deployment/staging/authority-schema.sql',
        'utf8',
      ),
    );
    if (storage !== undefined) {
      if (storage !== 'isolated-wp2-only')
        throw Error('FIXTURE_STORAGE_REFUSED');
      await authorityRoot.query(
        "SELECT timeline_authority.bind_objects('synthetic-m4b','wp2-objects-a','language-coach-wp2-a','wp2-object-store')",
      );
    }
    const initialize = {
      action: 'initialize',
      environment: aConfig.environment,
      storageIdentity: aConfig.storageIdentity,
      timelineId: M4B_TIMELINE,
      eventId: randomUUID(),
      expectedRevision: 0,
      operatorReference: 'synthetic-m4b-test',
    };
    await authorityRoot.query(
      'SELECT timeline_authority.transition($1::jsonb)',
      [JSON.stringify(initialize)],
    );
    const appMigrator = await client('application', 'migrator', appName);
    return {
      appName,
      appIdentity,
      authorityName,
      appRoot,
      appMigrator,
      authorityRoot,
      appConfig,
      authorityConfig,
      dispose,
      appClient: (role = 'runtime') => client('application', role, appName),
      authorityClient: (role = 'operator') =>
        client('authority', role, authorityName),
      database: (
        role = 'runtime',
        port?: number,
        extra: NodeJS.ProcessEnv = {},
      ) => {
        const db = new ApplicationDatabase(appConfig(role, port, extra));
        pools.push(db);
        return db;
      },
      authority: (role: 'reader' | 'operator' = 'reader', port?: number) => {
        const value = new IsolatedAuthority(
          authorityConfig(role, port),
          confirmation,
        );
        authorities.push(value);
        return value;
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
export async function createCoordinationFixture(
  extension?: 'synthetic-m6e-media-only',
  storage?: 'isolated-wp2-only',
) {
  const f = await provisionCoordinationBase(storage);
  try {
    await migrateIsolatedCoordination(
      f.appMigrator,
      'application',
      f.appConfig('migrator'),
      confirmation,
    );
    await migrateIsolatedCoordination(
      f.authorityRoot,
      'authority',
      f.authorityConfig(),
      confirmation,
    );
    if (extension === 'synthetic-m6e-media-only')
      await migrateMediaExclusion(
        f.appMigrator,
        f.appConfig('migrator'),
        extension,
      );
    else if (extension !== undefined) throw Error('FIXTURE_EXTENSION_REFUSED');
    await f.authorityRoot.query(
      'UPDATE timeline_authority.state SET application_storage_identity=$1,application_database_instance_id=$2',
      [f.appIdentity.storageIdentity, f.appIdentity.databaseInstanceId],
    );
    // Explicit synthetic pre-bound legacy deployment, not a new OPEN/IMPORT
    // capability. No normal operator can execute this legacy entry point now.
    const openEvent = randomUUID();
    const open = {
      action: 'open',
      environment: 'synthetic-m4b',
      storageIdentity: 'synthetic-m4b-authority',
      timelineId: M4B_TIMELINE,
      eventId: openEvent,
      expectedRevision: 1,
      operatorReference: 'synthetic-m4b-test',
      isolationReference: 'synthetic-fixture',
      uploadRecoveryReference: 'synthetic-no-media',
      historyContinuityReference: 'synthetic-fresh',
    };
    await f.authorityRoot.query(
      'SELECT timeline_authority.transition($1::jsonb)',
      [JSON.stringify(open)],
    );
    await f.appRoot.query(
      "INSERT INTO lc_app.coordination_binding VALUES(true,'synthetic-m4b','synthetic-m4b-authority',$1,1)",
      [M4B_TIMELINE],
    );
    const appEvent = randomUUID();
    await f.appRoot.query(
      `INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
      VALUES($1::lc_app.timeline_uuid,jsonb_build_object('eventId',$1::text,'action','initialize','targetTimelineId',$2::text),'initialize',$2::lc_app.timeline_uuid,0,'OPEN',clock_timestamp(),$3,2)`,
      [appEvent, M4B_TIMELINE, openEvent],
    );
    await f.appRoot.query(
      `INSERT INTO lc_app.application_timeline_control(singleton,data_timeline_id,write_state,control_version,fence_version,created_at,updated_at,last_event_id,last_intent_id,authority_revision_floor)
      VALUES('global',$1,'OPEN',0,0,clock_timestamp(),clock_timestamp(),$2,$3,2)`,
      [M4B_TIMELINE, appEvent, openEvent],
    );
    await f.appRoot.query(
      "INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,'One','one@example.invalid','synthetic'),($2,'Two','two@example.invalid','synthetic')",
      [M4B_OWNER, M4B_OTHER],
    );
    await f.appRoot
      .query(`INSERT INTO lc_app.lessons(id,lesson_id,target_language,language_key,title,description,category,difficulty,level,sort_order,duration,xp_reward)
      VALUES('333333333333333333333333','fixture-en-one','en','en','Fixture','Fixture','Fixture','easy','Beginner',1,1,10)`);
    const reader = f.authority(),
      operator = f.authority('operator');
    const repositories = createIsolatedWriteRepositories(
      f.database(),
      reader,
      confirmation,
      extension ? 'm6e-media' : 'm4b',
    );
    const coordinator = new IsolatedCloseCoordinator(
      operator,
      f.database('operator'),
      confirmation,
      extension ? 'm6e-media' : 'm4b',
    );
    return {
      ...f,
      reader,
      operator,
      repositories,
      coordinator,
      plan: async () => {
        const s = await reader.snapshot();
        const c = await f.appRoot.query<{ control_version: string }>(
          'SELECT control_version FROM lc_app.application_timeline_control',
        );
        return captureClosePlan({
          kind: 'CLOSE',
          intentId: randomUUID(),
          coordinatorId: randomUUID(),
          environment: s.environment,
          authorityStorageIdentity: s.storage_identity,
          appStorageIdentity: s.application_storage_identity,
          appDatabaseInstanceId: s.application_database_instance_id,
          dataTimelineId: s.timeline_id,
          generation: s.generation,
          expectedRevision: s.revision,
          expectedControlVersion: c.rows[0].control_version,
          appEventId: randomUUID(),
        });
      },
    };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}
