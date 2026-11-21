import { Client, type ClientBase } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { IDENTITY_V4 } from './pg-config';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import {
  coordinationError,
  IsolatedCoordinationError,
  type CoordinationSnapshot,
} from './isolated-coordination-contract';
import { verifyGenerationSchema } from './generation-migrations';
export interface WitnessConfig {
  readonly connectionString: string;
  readonly database: string;
  readonly role: 'timeline_reader' | 'timeline_operator';
  readonly identity: string;
  readonly authorityDatabase: string;
  readonly minimumCheckpointId: string;
}
const configurations = new WeakSet<WitnessConfig>(),
  instances = new WeakMap<IsolatedHighWater, WitnessConfig['role']>();
export function witnessConfig(
  uri: string,
  identity: string,
  authorityDatabase: string,
  minimumCheckpointId: string,
  confirmation?: 'synthetic-m4e-generation-tests',
): WitnessConfig {
  try {
    const u = new URL(uri),
      role = decodeURIComponent(u.username),
      database = u.pathname.slice(1);
    if (
      confirmation !== 'synthetic-m4e-generation-tests' ||
      u.protocol !== 'postgresql:' ||
      !['witness-postgres', '127.0.0.1'].includes(u.hostname) ||
      !/^lc_witness_test_[a-f0-9]{32}$/.test(database) ||
      !['timeline_reader', 'timeline_operator'].includes(role) ||
      !decodeURIComponent(u.password).startsWith('synthetic-m3a-') ||
      u.search ||
      u.hash ||
      !IDENTITY_V4.test(identity) ||
      !/^lc_authority_test_[a-f0-9]{32}$/.test(authorityDatabase) ||
      !IDENTITY_V4.test(minimumCheckpointId)
    )
      throw Error();
    const c = {
      database,
      role,
      identity,
      authorityDatabase,
      minimumCheckpointId,
    } as WitnessConfig;
    Object.defineProperty(c, 'connectionString', {
      value: u.toString(),
      enumerable: false,
    });
    configurations.add(c);
    return Object.freeze(c);
  } catch {
    throw new ApplicationPgError('CONFIGURATION');
  }
}
export async function verifyWitnessTarget(
  c: ClientBase,
  cfg: WitnessConfig,
  admin = false,
) {
  if (!configurations.has(cfg)) throw new ApplicationPgError('CONFIGURATION');
  const { rows } = await c.query<{
    database: string;
    role: string;
    current_role: string;
    owner: string;
    marker: string;
    safe: boolean;
    durable: boolean;
    profiles: boolean;
  }>(`SELECT current_database() AS database,session_user AS role,current_user AS current_role,pg_get_userbyid(d.datdba) AS owner,shobj_description(d.oid,'pg_database') AS marker,
 NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR has_database_privilege(session_user,current_database(),'CREATE') OR has_database_privilege(session_user,current_database(),'TEMP') OR has_schema_privilege(session_user,'public','CREATE')) AS safe,
 (NOT pg_is_in_recovery() AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND current_setting('fsync')='on' AND current_setting('full_page_writes')='on' AND current_setting('synchronous_commit')='on' AND current_setting('default_transaction_read_only')='off') AS durable,
 ((SELECT count(*) FROM pg_roles WHERE rolname IN('timeline_reader','timeline_operator','timeline_coordination_owner'))=3 AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN('timeline_reader','timeline_operator','timeline_coordination_owner') AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolcanlogin<>(rolname<>'timeline_coordination_owner') OR rolconnlimit<>CASE rolname WHEN 'timeline_reader' THEN 8 WHEN 'timeline_operator' THEN 2 ELSE -1 END)) AND NOT EXISTS(SELECT 1 FROM pg_auth_members a JOIN pg_roles p ON p.oid=a.member WHERE p.rolname IN('timeline_reader','timeline_operator','timeline_coordination_owner')) AND (SELECT count(*) FROM pg_default_acl WHERE defaclrole='timeline_coordination_owner'::regrole AND defaclnamespace=0 AND defaclobjtype='f' AND defaclacl::text='{timeline_coordination_owner=X/timeline_coordination_owner}')=1) AS profiles
 FROM pg_database d JOIN pg_roles r ON r.rolname=session_user WHERE d.datname=current_database()`);
  const r = rows[0];
  let marker: unknown;
  try {
    marker = JSON.parse(r?.marker ?? 'null');
  } catch {
    marker = null;
  }
  if (
    !r ||
    r.database !== cfg.database ||
    r.role !== (admin ? 'lc_m4e_witness_bootstrap' : cfg.role) ||
    r.current_role !== r.role ||
    r.owner !== 'lc_m4e_witness_bootstrap' ||
    (!admin && !r.safe) ||
    !r.durable ||
    !r.profiles ||
    !isDeepStrictEqual(marker, {
      purpose: 'language-coach-independent-checkpoint',
      database: cfg.database,
      identity: cfg.identity,
    })
  )
    throw new ApplicationPgError('IDENTITY');
}
interface Checkpoint {
  checkpoint_id: string;
  authority_database: string;
  ordinal: string;
  observation: Record<string, string>;
  previous_sha256: string;
  sha256: string;
  actor: string;
  valid: boolean;
}
export const isIsolatedHighWater = (
  v: IsolatedHighWater,
  role?: WitnessConfig['role'],
) =>
  instances.has(v) &&
  (role === undefined || instances.get(v) === role) &&
  Object.getPrototypeOf(v) === IsolatedHighWater.prototype;
export class IsolatedHighWater {
  private active = 0;
  constructor(
    private readonly cfg: WitnessConfig,
    confirmation?: 'synthetic-m4e-generation-tests',
  ) {
    if (
      confirmation !== 'synthetic-m4e-generation-tests' ||
      !configurations.has(cfg)
    )
      throw new ApplicationPgError('DISABLED');
    instances.set(this, cfg.role);
  }
  private async connection<T>(
    work: (c: Client, commit: () => void) => Promise<T>,
  ) {
    if (this.active >= 4) throw new ApplicationPgError('TIMEOUT');
    this.active++;
    const c = new Client({
      connectionString: this.cfg.connectionString,
      connectionTimeoutMillis: 500,
      statement_timeout: 1500,
      query_timeout: 2000,
      application_name: 'synthetic-m4e-checkpoint',
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    c.on('error', () => undefined);
    let committing = false;
    try {
      await c.connect();
      await verifyGenerationSchema(c, 'witness', this.cfg);
      return await work(c, () => {
        committing = true;
      });
    } catch (error) {
      const safe = coordinationError(error);
      if (
        committing &&
        (!safe.sqlState ||
          ['CONNECTION', 'TIMEOUT', 'DATABASE'].includes(safe.category))
      )
        throw new ApplicationPgError('UNKNOWN_COMMIT');
      throw safe;
    } finally {
      await c.end().catch(() => undefined);
      this.active--;
    }
  }
  private async checkpoints() {
    return this.connection(async (c) => {
      const { rows } = await c.query<Checkpoint>(
        `SELECT *,sha256=encode(sha256(convert_to(previous_sha256||observation::text,'UTF8')),'hex') AS valid FROM timeline_authority.checkpoints WHERE authority_database=$1 ORDER BY ordinal`,
        [this.cfg.authorityDatabase],
      );
      if (rows.length > 10000)
        throw new IsolatedCoordinationError('HIGH_WATER_CONFLICT');
      let previous = '0'.repeat(64);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (
          !r.valid ||
          r.ordinal !== String(i + 1) ||
          r.previous_sha256 !== previous ||
          r.actor !== 'timeline_operator' ||
          r.observation.authorityDatabase !== this.cfg.authorityDatabase ||
          r.observation.checkpointId !== r.checkpoint_id
        )
          throw new IsolatedCoordinationError('HIGH_WATER_CONFLICT');
        previous = r.sha256;
      }
      return rows;
    });
  }
  async assertObservation(
    s: CoordinationSnapshot & { authorityDatabase: string },
  ) {
    if (s.authorityDatabase !== this.cfg.authorityDatabase)
      throw new IsolatedCoordinationError('HIGH_WATER_CONFLICT');
    const rows = await this.checkpoints(),
      last = rows.at(-1);
    if (
      !last ||
      !rows.some((r) => r.checkpoint_id === this.cfg.minimumCheckpointId)
    )
      throw new IsolatedCoordinationError('HIGH_WATER_REQUIRED');
    const r = last.observation;
    if (
      r.generation !== s.generation ||
      r.revision !== s.revision ||
      r.timelineId !== s.timeline_id ||
      r.checkpointId !== s.last_event ||
      r.environment !== s.environment ||
      r.authorityStorageIdentity !== s.storage_identity ||
      r.appStorageIdentity !== s.application_storage_identity ||
      r.appDatabaseInstanceId !== s.application_database_instance_id ||
      r.mode !== s.mode ||
      r.issuedCount !== s.issued_count ||
      r.auditCount !== s.audit_count
    )
      throw new IsolatedCoordinationError('HIGH_WATER_CONFLICT');
    return Object.freeze({ ...last, observation: Object.freeze({ ...r }) });
  }
  async checkpoint(
    authority: IsolatedAuthority,
    confirmation?: 'synthetic-fixture-generation-checkpoint',
  ) {
    if (
      !isIsolatedAuthority(authority) ||
      this.cfg.role !== 'timeline_operator'
    )
      throw new ApplicationPgError('DISABLED');
    const s = await authority.checkpointObservation();
    if (s.authorityDatabase !== this.cfg.authorityDatabase)
      throw new IsolatedCoordinationError('HIGH_WATER_CONFLICT');
    const r = {
      checkpointId: s.last_event,
      authorityDatabase: s.authorityDatabase,
      environment: s.environment,
      authorityStorageIdentity: s.storage_identity,
      appStorageIdentity: s.application_storage_identity,
      appDatabaseInstanceId: s.application_database_instance_id,
      timelineId: s.timeline_id,
      generation: s.generation,
      revision: s.revision,
      issuedCount: s.issued_count,
      auditCount: s.audit_count,
      mode: s.mode,
    };
    return this.connection(async (c, commit) => {
      await c.query('BEGIN');
      try {
        await c.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('transaction_timeout','4s',true),set_config('synchronous_commit','on',true)",
        );
        const result = await c.query<{ checkpoint: Checkpoint }>(
          'SELECT timeline_authority.append_checkpoint($1::jsonb,$2::boolean) AS checkpoint',
          [
            JSON.stringify(r),
            confirmation === 'synthetic-fixture-generation-checkpoint',
          ],
        );
        commit();
        if ((await c.query('COMMIT')).command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return Object.freeze(result.rows[0].checkpoint);
      } catch (error) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }
}
