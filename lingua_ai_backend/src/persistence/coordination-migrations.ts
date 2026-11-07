import type { ClientBase } from 'pg';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  checkedApplicationPgConfig,
  type ApplicationPgConfig,
} from './pg-config';
import { ApplicationPgError } from './pg-errors';
import {
  applicationMigrationDirectory,
  loadApplicationManifest,
  sha256,
  verifyApplicationSchema,
  verifyApplicationTarget,
  verifyApplicationCatalogScope,
} from './pg-schema';

export type CoordinationStore = 'application' | 'authority';
export interface IsolatedAuthorityConfig {
  readonly connectionString: string;
  readonly database: string;
  readonly role: 'timeline_reader' | 'timeline_operator';
  readonly environment: 'synthetic-m4b';
  readonly storageIdentity: 'synthetic-m4b-authority';
  readonly databaseInstanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
}
const configurations = new WeakSet<IsolatedAuthorityConfig>();
export function isolatedAuthorityConfig(
  uri: string,
  confirmation?: 'synthetic-m4b-tests',
): IsolatedAuthorityConfig {
  const fail = (): never => {
    throw new ApplicationPgError('CONFIGURATION');
  };
  try {
    const url = new URL(uri),
      role = decodeURIComponent(url.username),
      database = url.pathname.slice(1);
    if (
      confirmation !== 'synthetic-m4b-tests' ||
      url.protocol !== 'postgresql:' ||
      !['authority-postgres', '127.0.0.1'].includes(url.hostname) ||
      !/^lc_authority_test_[0-9a-f]{32}$/.test(database) ||
      !['timeline_reader', 'timeline_operator'].includes(role) ||
      !decodeURIComponent(url.password).startsWith('synthetic-m3a-') ||
      url.search ||
      url.hash
    )
      return fail();
    const config = {
      database,
      role,
      environment: 'synthetic-m4b',
      storageIdentity: 'synthetic-m4b-authority',
      databaseInstanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    } as IsolatedAuthorityConfig;
    Object.defineProperty(config, 'connectionString', {
      value: url.toString(),
      enumerable: false,
    });
    configurations.add(config);
    return Object.freeze(config);
  } catch {
    return fail();
  }
}
export function checkedIsolatedAuthorityConfig(
  config: IsolatedAuthorityConfig,
) {
  if (!configurations.has(config))
    throw new ApplicationPgError('CONFIGURATION');
  return config;
}
export async function verifyAuthorityTarget(
  client: ClientBase,
  config: IsolatedAuthorityConfig,
  administration = false,
) {
  checkedIsolatedAuthorityConfig(config);
  const { rows } = await client.query<{
    database: string;
    role: string;
    current_role: string;
    owner: string;
    marker: string;
    primary: boolean;
    version_ok: boolean;
    durable: boolean;
    unsafe: boolean;
    profiles: boolean;
    memberships: string;
    defaults: string;
  }>(`SELECT
    current_database() AS database,session_user AS role,current_user AS current_role,pg_get_userbyid(d.datdba) AS owner,shobj_description(d.oid,'pg_database') AS marker,
    NOT pg_is_in_recovery() AS primary,(current_setting('server_version_num')::int BETWEEN 170000 AND 179999) AS version_ok,
    (current_setting('fsync')='on' AND current_setting('full_page_writes')='on' AND current_setting('synchronous_commit')='on' AND current_setting('default_transaction_read_only')='off') AS durable,
    (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR has_schema_privilege(session_user,'public','CREATE')
      OR has_database_privilege(session_user,current_database(),'CREATE') OR has_database_privilege(session_user,current_database(),'TEMP')) AS unsafe,
    ((SELECT count(*) FROM pg_roles WHERE rolname IN ('timeline_reader','timeline_operator','timeline_coordination_owner'))=3 AND
      NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('timeline_reader','timeline_operator','timeline_coordination_owner') AND
       (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolcanlogin<>(rolname<>'timeline_coordination_owner') OR
        rolconnlimit<>CASE rolname WHEN 'timeline_reader' THEN 8 WHEN 'timeline_operator' THEN 2 ELSE -1 END))) AS profiles,
    (SELECT count(*)::text FROM pg_auth_members m JOIN pg_roles c ON c.oid=m.member WHERE c.rolname IN ('timeline_reader','timeline_operator','timeline_coordination_owner')) AS memberships,
    (SELECT count(*)::text FROM pg_default_acl WHERE defaclrole='timeline_coordination_owner'::regrole AND defaclnamespace=0 AND defaclobjtype='f' AND defaclacl::text='{timeline_coordination_owner=X/timeline_coordination_owner}') AS defaults
    FROM pg_database d JOIN pg_roles r ON r.rolname=session_user WHERE d.datname=current_database()`);
  const row = rows[0];
  let marker: unknown;
  try {
    marker = JSON.parse(row?.marker ?? 'null');
  } catch {
    marker = null;
  }
  if (
    !row ||
    row.database !== config.database ||
    row.role !==
      (administration ? 'lc_m4b_authority_bootstrap' : config.role) ||
    row.current_role !== row.role ||
    row.owner !== 'lc_m4b_authority_bootstrap' ||
    !row.primary ||
    !row.version_ok ||
    !row.durable ||
    (!administration && row.unsafe) ||
    !row.profiles ||
    row.memberships !== '0' ||
    row.defaults !== '1' ||
    !isDeepStrictEqual(marker, {
      purpose: 'language-coach-m4b-authority',
      database: config.database,
      environment: config.environment,
      storageIdentity: config.storageIdentity,
      databaseInstanceId: config.databaseInstanceId,
    })
  )
    throw new ApplicationPgError('IDENTITY');
}
export async function coordinationCatalogDigest(
  client: ClientBase,
  store: CoordinationStore,
) {
  if (store === 'application') await verifyApplicationCatalogScope(client);
  const schemas =
    store === 'application' ? ['lc_app', 'lc_meta'] : ['timeline_authority'];
  const extras = await client.query<{ count: string }>(
    `SELECT (
    (SELECT count(*) FROM pg_namespace WHERE nspname<>ALL($1::text[]) AND nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')+
    (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname='public') OR (n.nspname=ANY($1::text[]) AND (c.relkind NOT IN ('r','i','v','S') OR (c.relkind='S' AND n.nspname<>'timeline_authority'))))+
    (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]))+
    (SELECT count(*) FROM pg_extension WHERE extname<>'plpgsql')+(SELECT count(*) FROM pg_event_trigger)+(SELECT count(*) FROM pg_foreign_server)+
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')+
    (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public')+
    (SELECT count(*) FROM pg_operator p JOIN pg_namespace n ON n.oid=p.oprnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')+
    (SELECT count(*) FROM pg_collation p JOIN pg_namespace n ON n.oid=p.collnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_conversion p JOIN pg_namespace n ON n.oid=p.connamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_opclass p JOIN pg_namespace n ON n.oid=p.opcnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_opfamily p JOIN pg_namespace n ON n.oid=p.opfnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_statistic_ext p JOIN pg_namespace n ON n.oid=p.stxnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_ts_config p JOIN pg_namespace n ON n.oid=p.cfgnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_ts_dict p JOIN pg_namespace n ON n.oid=p.dictnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_ts_parser p JOIN pg_namespace n ON n.oid=p.prsnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    +(SELECT count(*) FROM pg_ts_template p JOIN pg_namespace n ON n.oid=p.tmplnamespace WHERE n.nspname=ANY($1::text[]) OR n.nspname='public')
    )::text AS count`,
    [schemas],
  );
  if (extras.rows[0].count !== '0')
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  const result = await client.query<{ item: string }>(
    `SELECT item FROM (
    SELECT jsonb_build_array('schema',n.nspname,pg_get_userbyid(n.nspowner),n.nspacl::text)::text AS item FROM pg_namespace n WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('relation',n.nspname,c.relname,c.relkind,pg_get_userbyid(c.relowner),c.relacl::text,c.relrowsecurity,c.relforcerowsecurity,
      CASE WHEN c.relkind='v' THEN pg_get_viewdef(c.oid,true) ELSE NULL END)::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('column',n.nspname,c.relname,a.attname,a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attidentity,a.attgenerated,a.attacl::text,co.collname)::text
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum LEFT JOIN pg_collation co ON co.oid=a.attcollation
      WHERE n.nspname=ANY($1::text[]) AND a.attnum>0 AND NOT a.attisdropped
    UNION ALL SELECT jsonb_build_array('constraint',n.nspname,c.conname,c.contype,c.convalidated,c.condeferrable,c.condeferred,pg_get_constraintdef(c.oid,true))::text FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('index',n.nspname,c.relname,i.indisvalid,i.indisready,pg_get_indexdef(i.indexrelid))::text FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('function',n.nspname,p.proname,pg_get_functiondef(p.oid),pg_get_userbyid(p.proowner),p.proacl::text,p.prosecdef)::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('trigger',n.nspname,c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true))::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND NOT t.tgisinternal
    UNION ALL SELECT jsonb_build_array('type',n.nspname,t.typname,t.typtype,format_type(t.typbasetype,t.typtypmod),t.typnotnull,t.typdefault,pg_get_userbyid(t.typowner),t.typacl::text)::text FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=ANY($1::text[]) AND t.typtype<>'c' AND t.typelem=0
    UNION ALL SELECT jsonb_build_array('sequence',n.nspname,c.relname,format_type(s.seqtypid,NULL),s.seqstart,s.seqincrement,s.seqmax,s.seqmin,s.seqcache,s.seqcycle)::text FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[])
    UNION ALL SELECT jsonb_build_array('default_acl',pg_get_userbyid(d.defaclrole),d.defaclnamespace=0,d.defaclobjtype,d.defaclacl::text)::text FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
      WHERE n.nspname=ANY($1::text[]) OR (d.defaclnamespace=0 AND pg_get_userbyid(d.defaclrole)=ANY($2::text[]))
    ) v ORDER BY item COLLATE "C"`,
    [
      schemas,
      store === 'application'
        ? ['lc_app_owner']
        : ['timeline_coordination_owner'],
    ],
  );
  return sha256(JSON.stringify(result.rows.map((row) => row.item)));
}
interface Manifest {
  format: 1;
  store: CoordinationStore;
  id: string;
  sha256: string;
  baseCatalogSha256: string;
  catalogSha256: string;
  baseline: string;
}
export function loadCoordinationMigration(store: CoordinationStore) {
  if (!['application', 'authority'].includes(store))
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  try {
    const directory = resolve(
      applicationMigrationDirectory(),
      '../coordination',
      store,
    );
    const name =
      store === 'application'
        ? '0001_fenced_transactions'
        : '0001_close_intents';
    const paths = [
      directory,
      resolve(directory, 'manifest.json'),
      resolve(directory, name + '.sql'),
    ];
    if (
      paths.some((file) => lstatSync(file).isSymbolicLink()) ||
      JSON.stringify(readdirSync(directory).sort()) !==
        JSON.stringify([name + '.sql', 'manifest.json'].sort())
    )
      throw Error();
    const raw = readFileSync(paths[1]),
      bytes = readFileSync(paths[2]);
    const manifest = JSON.parse(raw.toString('utf8')) as Manifest;
    if (
      manifest.format !== 1 ||
      manifest.store !== store ||
      manifest.id !== name ||
      manifest.baseline !== 'M4-A-isolated-only' ||
      Reflect.ownKeys(manifest).length !== 7 ||
      raw.includes(13) ||
      raw.includes(0) ||
      raw.toString('utf8').startsWith('\ufeff') ||
      !Buffer.from(raw.toString('utf8')).equals(raw) ||
      !(['sha256', 'baseCatalogSha256', 'catalogSha256'] as const).every(
        (key) => /^[0-9a-f]{64}$/.test(manifest[key]),
      ) ||
      bytes.includes(13) ||
      bytes.includes(0) ||
      bytes.toString('utf8').startsWith('\ufeff') ||
      !Buffer.from(bytes.toString('utf8')).equals(bytes) ||
      sha256(bytes) !== manifest.sha256
    )
      throw Error();
    return Object.freeze({
      manifest: Object.freeze(manifest),
      sql: bytes.toString('utf8'),
      digest: sha256(raw),
    });
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
export async function verifyCoordinationSchema(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
  administration = false,
) {
  if (store === 'application')
    await verifyApplicationTarget(client, config as ApplicationPgConfig);
  else
    await verifyAuthorityTarget(
      client,
      config as IsolatedAuthorityConfig,
      administration,
    );
  const loaded = loadCoordinationMigration(store);
  if (
    (await coordinationCatalogDigest(client, store)) !==
    loaded.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyCoordinationHistory(client, store, config);
}
/** Invoke only after the selected catalog seal has been established. */
export async function verifyCoordinationHistory(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
) {
  const loaded = loadCoordinationMigration(store);
  const table =
    store === 'application'
      ? 'lc_meta.coordination_migrations'
      : 'timeline_authority.coordination_schema_migrations';
  const history = await client.query<{
    migration_id: string;
    file_sha256: string;
    manifest_sha256: string;
  }>(`SELECT migration_id,file_sha256,manifest_sha256 FROM ${table}`);
  if (
    history.rowCount !== 1 ||
    history.rows[0].migration_id !== loaded.manifest.id ||
    history.rows[0].file_sha256 !== loaded.manifest.sha256 ||
    history.rows[0].manifest_sha256 !== loaded.digest
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  if (store === 'application') {
    const identity = await client.query<{
      environment: string;
      storage_identity: string;
      database_instance_id: string;
    }>(
      'SELECT environment,storage_identity,database_instance_id FROM lc_meta.database_identity WHERE singleton',
    );
    const expected = (config as ApplicationPgConfig).identity;
    if (
      identity.rowCount !== 1 ||
      identity.rows[0].environment !== expected?.environment ||
      identity.rows[0].storage_identity !== expected.storageIdentity ||
      identity.rows[0].database_instance_id !== expected.databaseInstanceId
    )
      throw new ApplicationPgError('IDENTITY');
    const original = loadApplicationManifest();
    const rows = await client.query<{
      migration_id: string;
      file_sha256: string;
      manifest_sha256: string;
      ordinal: number;
    }>(
      'SELECT migration_id,file_sha256,manifest_sha256,ordinal FROM lc_meta.schema_migrations ORDER BY ordinal',
    );
    if (
      rows.rowCount !== 6 ||
      rows.rows.some(
        (row, index) =>
          row.migration_id !== original.manifest.entries[index].id ||
          row.file_sha256 !== original.manifest.entries[index].sha256 ||
          row.manifest_sha256 !== original.digest ||
          row.ordinal !== index + 1,
      )
    )
      throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
/** No CLI/startup integration. The caller must own a newly provisioned synthetic
 * target. Each sealed extension and its history commit atomically; no repair. */
export async function migrateIsolatedCoordination(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
  confirmation?: 'synthetic-m4b-tests',
) {
  if (confirmation !== 'synthetic-m4b-tests')
    throw new ApplicationPgError('DISABLED');
  if (store === 'application') {
    config = checkedApplicationPgConfig(config as ApplicationPgConfig);
    if (config.role !== 'lc_app_migrator')
      throw new ApplicationPgError('CONFIGURATION');
  } else checkedIsolatedAuthorityConfig(config as IsolatedAuthorityConfig);
  const loaded = loadCoordinationMigration(store);
  if (store === 'application')
    await verifyApplicationTarget(client, config as ApplicationPgConfig);
  else
    await verifyAuthorityTarget(
      client,
      config as IsolatedAuthorityConfig,
      true,
    );
  await client.query('BEGIN');
  let committing = false;
  try {
    await client.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','15s',true)",
    );
    await client.query('SELECT pg_advisory_xact_lock(110014,2)');
    if (loadCoordinationMigration(store).digest !== loaded.digest)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const seal = await coordinationCatalogDigest(client, store);
    if (seal === loaded.manifest.catalogSha256) {
      if (store === 'application')
        await client.query('SET LOCAL ROLE lc_app_owner');
      await verifyCoordinationSchema(
        client,
        store,
        config,
        store === 'authority',
      );
      await client.query('ROLLBACK');
      return;
    }
    if (seal !== loaded.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const consumers = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename=ANY($1::text[])`,
      [
        store === 'application'
          ? [
              'lc_app_runtime',
              'lc_app_reference',
              'lc_app_probe',
              'lc_app_operator',
              'lc_app_audit',
            ]
          : ['timeline_reader', 'timeline_operator'],
      ],
    );
    if (consumers.rows[0].count !== '0')
      throw new ApplicationPgError('DISABLED');
    if (store === 'application') {
      await client.query('SET LOCAL ROLE lc_app_owner');
      await verifyApplicationSchema(client, config as ApplicationPgConfig);
      const control = await client.query<{ write_state: string }>(
        'SELECT write_state FROM lc_app.application_timeline_control',
      );
      if (
        (control.rowCount ?? 0) > 1 ||
        control.rows.some((row) => row.write_state !== 'CLOSED')
      )
        throw new ApplicationPgError('DISABLED');
    } else {
      const state = await client.query<{
        mode: string;
        valid: boolean;
        pending: string;
      }>(`SELECT mode,(is_primary AND ledger_valid AND audit_valid AND issued_count=generation AND audit_count=revision) AS valid,
        pending_effect_count::text AS pending FROM timeline_authority.current_state`);
      if (
        state.rowCount !== 1 ||
        state.rows[0].mode !== 'CLOSED' ||
        !state.rows[0].valid ||
        state.rows[0].pending !== '0'
      )
        throw new ApplicationPgError('DISABLED');
    }
    await client.query(loaded.sql);
    const table =
      store === 'application'
        ? 'lc_meta.coordination_migrations'
        : 'timeline_authority.coordination_schema_migrations';
    await client.query(
      `INSERT INTO ${table}(migration_id,file_sha256,manifest_sha256,actor) VALUES($1,$2,$3,session_user)`,
      [loaded.manifest.id, loaded.manifest.sha256, loaded.digest],
    );
    if (
      (await coordinationCatalogDigest(client, store)) !==
      loaded.manifest.catalogSha256
    )
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyCoordinationSchema(
      client,
      store,
      config,
      store === 'authority',
    );
    committing = true;
    await client.query('COMMIT');
    committing = false;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw error;
  }
}
