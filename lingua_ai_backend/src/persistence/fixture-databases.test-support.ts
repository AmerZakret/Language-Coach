import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const profiles = {
  'app-postgres': ['lc_app_m3a', 'lc_app_bootstrap', 'lc_app_owner', 'app'],
  'authority-postgres': [
    'lc_authority_m4b',
    'lc_m4b_authority_bootstrap',
    'lc_m4b_authority_bootstrap',
    'authority',
  ],
  'witness-postgres': [
    'lc_witness_m4e',
    'lc_m4e_witness_bootstrap',
    'lc_m4e_witness_bootstrap',
    'witness',
  ],
} as const;
const setting = 'lc_fixture.owner_token';
type Connection = {
  host: keyof typeof profiles;
  database: string;
  user: string;
  password: string;
};
type Database = {
  connection: Connection;
  system: string;
  name: string;
  owner: string;
  oid: string;
  marker: string;
  lockKey: string;
};

function connectionFor(admin: Client): Connection {
  const host = admin.host as keyof typeof profiles;
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.APPLICATION_PG_ENVIRONMENT !== 'synthetic-m3a' ||
    process.env.NODE_ENV === 'production' ||
    !Object.hasOwn(profiles, host) ||
    admin.port !== 5432 ||
    admin.database !== profiles[host][0] ||
    admin.user !== profiles[host][1] ||
    !admin.password?.startsWith('synthetic-m3a-')
  )
    throw Error('FIXTURE_DATABASE_TARGET_REFUSED');
  return {
    host,
    database: admin.database,
    user: admin.user,
    password: admin.password,
  };
}

async function withFixtureLock<T>(
  connection: Connection,
  lockKey: string,
  work: (client: Client, system: string) => Promise<T>,
) {
  // A fresh maintenance session owns the lock. Disconnecting fixture pools for
  // a restart does not discard database ownership or require FORCE on DROP.
  const client = new Client({
    ...connection,
    port: 5432,
    ssl: false,
    connectionTimeoutMillis: 2000,
    statement_timeout: 12000,
    options: '-c search_path=pg_catalog -c lock_timeout=2000',
    application_name: 'synthetic-fixture-lifecycle',
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    const { rows } = await client.query<{
      system: string;
      valid: boolean;
    }>(
      `SELECT system_identifier::text AS system,
         current_database()=$1 AND session_user=$2 AND current_user=$2
         AND NOT pg_is_in_recovery() AND current_setting('server_version_num')::int/10000=17 AS valid
       FROM pg_control_system()`,
      [connection.database, connection.user],
    );
    if (!rows[0]?.valid) throw Error('FIXTURE_DATABASE_SERVER_REFUSED');
    await client.query('SELECT pg_advisory_lock(110014, hashtext($1))', [
      lockKey,
    ]);
    return await work(client, rows[0].system);
  } finally {
    await client.end();
  }
}

async function observe(
  client: Client,
  name: string,
  oid?: string,
  marker?: string,
) {
  return client.query<{
    name: string;
    oid: string;
    owner: string;
    owned: boolean;
  }>(
    `SELECT d.datname AS name, d.oid::text AS oid, pg_get_userbyid(d.datdba) AS owner,
        NOT d.datistemplate AND EXISTS (
          SELECT 1 FROM pg_db_role_setting s
          WHERE s.setdatabase=d.oid AND s.setrole=0 AND $3=ANY(s.setconfig)
        ) AS owned
      FROM pg_database d WHERE d.datname=$1 OR d.oid=$2::oid`,
    [name, oid ?? null, marker ? `${setting}=${marker}` : null],
  );
}

export class FixtureDatabases {
  private readonly owned = new Set<Database>();
  private readonly pending = new Set<Promise<string>>();
  private disposal?: Promise<void>;
  private sealed = false;

  constructor(
    private readonly lifetime: 'disposable' | 'staging' = 'disposable',
  ) {}

  create(admin: Client, template?: string): Promise<string> {
    if (this.sealed) throw Error('FIXTURE_DATABASE_REGISTRY_CLOSED');
    const connection = connectionFor(admin);
    const [, , owner, kind] = profiles[connection.host];
    const source = template
      ? [...this.owned].find(
          (db) =>
            db.name === template && db.connection.host === connection.host,
        )
      : undefined;
    if (template && !source) throw Error('FIXTURE_DATABASE_TEMPLATE_REFUSED');
    const name = `lc_${kind}_test_${randomUUID().replaceAll('-', '')}`;
    const marker = `${this.lifetime}_${randomUUID()}`;
    const lockKey =
      this.lifetime === 'staging' ? `fixture-staging-${kind}` : name;
    const created = withFixtureLock(
      connection,
      lockKey,
      async (client, system) => {
        if (source && !(await this.verifyOwned(client, source, system)))
          throw Error('FIXTURE_DATABASE_TEMPLATE_REFUSED');
        if (this.lifetime === 'staging') {
          const result = await client.query<{ used: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM pg_db_role_setting s
             JOIN pg_database d ON d.oid=s.setdatabase
             CROSS JOIN LATERAL unnest(s.setconfig) AS config(value)
             WHERE s.setrole=0 AND left(d.datname, length($1))=$1
               AND left(config.value, length($2))=$2) AS used`,
            [`lc_${kind}_test_`, `${setting}=staging_`],
          );
          if (result.rows[0]?.used)
            throw Error('FIXTURE_STAGING_RETENTION_LIMIT');
        }
        try {
          // ALLOW_CONNECTIONS is disabled until the private marker is durable.
          const from = source
            ? ` TEMPLATE ${client.escapeIdentifier(source.name)}`
            : '';
          await client.query(
            `CREATE DATABASE ${name} OWNER ${owner}${from} ALLOW_CONNECTIONS false`,
          );
          const { rows } = await observe(client, name);
          if (rows.length !== 1 || rows[0].owner !== owner)
            throw Error('FIXTURE_DATABASE_CREATION_UNVERIFIED');
          const db = {
            connection,
            system,
            name,
            owner,
            oid: rows[0].oid,
            marker,
            lockKey,
          };
          // Preserve the capability if the next command commits but loses its
          // acknowledgement. Disposal still requires the durable token.
          this.owned.add(db);
          await client.query(
            `ALTER DATABASE ${name} SET ${setting} TO ${client.escapeLiteral(marker)}`,
          );
          await client.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
          await client.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
          return name;
        } catch (error) {
          // A lost CREATE or marker acknowledgement never permits name-only
          // cleanup. Report the exact uncertain fixture for manual inspection.
          throw new Error(`FIXTURE_DATABASE_SETUP_FAILED (${name})`, {
            cause: error,
          });
        }
      },
    );
    this.pending.add(created);
    void created.then(
      () => this.pending.delete(created),
      () => this.pending.delete(created),
    );
    return created;
  }

  retainStaging() {
    if (this.lifetime !== 'staging' || this.sealed || this.pending.size !== 0)
      throw Error('FIXTURE_STAGING_RETENTION_REFUSED');
    this.sealed = true;
    this.owned.clear();
  }

  private async verifyOwned(client: Client, db: Database, system: string) {
    if (system !== db.system) throw Error('FIXTURE_DATABASE_SERVER_CHANGED');
    const { rows } = await observe(client, db.name, db.oid, db.marker);
    if (rows.length === 0) return false;
    const [row] = rows;
    if (
      rows.length !== 1 ||
      row.name !== db.name ||
      row.oid !== db.oid ||
      row.owner !== db.owner ||
      !row.owned
    )
      throw Error(`FIXTURE_DATABASE_OWNERSHIP_REFUSED (${db.name})`);
    return true;
  }

  dispose(): Promise<void> {
    this.sealed = true;
    this.disposal ??= this.dropAll().finally(() => {
      this.disposal = undefined;
    });
    return this.disposal;
  }

  private async dropAll() {
    await Promise.allSettled(this.pending);
    const results = await Promise.allSettled(
      [...this.owned].map(async (db) => {
        await withFixtureLock(
          db.connection,
          db.lockKey,
          async (client, system) => {
            if (!(await this.verifyOwned(client, db, system))) return;
            try {
              await client.query(
                `DROP DATABASE ${client.escapeIdentifier(db.name)}`,
              );
            } catch (error) {
              throw new Error(`FIXTURE_DATABASE_DROP_FAILED (${db.name})`, {
                cause: error,
              });
            }
          },
        );
        this.owned.delete(db);
      }),
    );
    const failures = results.filter((r) => r.status === 'rejected');
    if (failures.length)
      throw new AggregateError(
        failures.map((r) => r.reason as unknown),
        'Fixture database cleanup failed',
      );
  }
}

export async function closeFixtureResources(resources: Promise<void>[]) {
  const closed = await Promise.allSettled(resources);
  const failures = closed.filter((r) => r.status === 'rejected');
  if (failures.length)
    throw new AggregateError(
      failures.map((r) => r.reason as unknown),
      'Fixture connection cleanup failed',
    );
}

const cleanupFailures: unknown[] = [];
if (typeof afterAll === 'function') {
  afterAll(() => {
    if (cleanupFailures.length)
      throw new AggregateError(
        cleanupFailures,
        'Fixture teardown failed; see separate test results',
      );
  });
}

// Callers commonly dispose in finally. Report teardown independently, so a
// cleanup error does not replace the test or provisioning error.
export async function reportFixtureCleanup(...tasks: (() => Promise<void>)[]) {
  for (const task of tasks) {
    try {
      await task();
    } catch (error) {
      cleanupFailures.push(error);
      console.error('Synthetic fixture teardown failed', error);
      if (typeof afterAll !== 'function') process.exitCode = 1;
    }
  }
}
