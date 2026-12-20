import { Client } from 'pg';
import {
  FixtureDatabases,
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';

jest.setTimeout(25_000);

const password = process.env.M3A_ADMIN_PASSWORD;
if (!password?.startsWith('synthetic-m3a-'))
  throw Error('SYNTHETIC_FIXTURE_PASSWORD_REQUIRED');
const targets = [
  ['app-postgres', 'lc_app_bootstrap', 'lc_app_m3a'],
  ['authority-postgres', 'lc_m4b_authority_bootstrap', 'lc_authority_m4b'],
  ['witness-postgres', 'lc_m4e_witness_bootstrap', 'lc_witness_m4e'],
] as const;

function clientFor(
  target: (typeof targets)[number],
  database = target[2] as string,
) {
  return new Client({
    host: target[0],
    port: 5432,
    user: target[1],
    database,
    password,
    connectionTimeoutMillis: 2000,
  });
}

async function expectOwnershipRefusal(disposal: Promise<void>) {
  const failure: unknown = await disposal.then(
    () => {
      throw new Error('Expected fixture disposal to refuse ownership');
    },
    (error: unknown) => error,
  );
  if (!(failure instanceof AggregateError))
    throw new Error('Expected an aggregate cleanup error', { cause: failure });
  const errors: unknown[] = failure.errors;
  expect(errors).toHaveLength(1);
  const [error] = errors;
  if (!(error instanceof Error))
    throw new Error('Expected a fixture cleanup error', { cause: error });
  expect(error.message).toContain('OWNERSHIP_REFUSED');
}

describe('disposable PostgreSQL fixture lifecycle', () => {
  let admin: Client;
  const preexisting = 'lc_app_test_00000000000000000000000000000000';
  beforeAll(async () => {
    admin = clientFor(targets[0]);
    await admin.connect();
    const probe = await admin.query<{ fixture: string }>(
      "SELECT current_setting('lc_fixture.focused_test', true) AS fixture",
    );
    if (probe.rows[0]?.fixture !== 'tmpfs-only')
      throw Error('DEDICATED_LIFECYCLE_TEST_SERVER_REQUIRED');
    await admin.query(`CREATE DATABASE ${preexisting} OWNER lc_app_owner`);
  });
  afterAll(async () => {
    await admin.end();
  });

  async function exists(name: string) {
    return (
      (await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [name]))
        .rowCount === 1
    );
  }

  test('drops owned app, authority and witness databases after clients close', async () => {
    const owned = new FixtureDatabases();
    const names = await Promise.all(
      targets.map((target) => owned.create(clientFor(target))),
    );
    const active = names.map((name, index) => clientFor(targets[index], name));
    try {
      await Promise.all(active.map((client) => client.connect()));
      const markers = await Promise.all(
        active.map((client) =>
          client.query<{ marker: string }>(
            "SELECT current_setting('lc_fixture.owner_token') AS marker",
          ),
        ),
      );
      expect(new Set(markers.map((result) => result.rows[0].marker)).size).toBe(
        3,
      );
    } finally {
      await reportFixtureCleanup(
        () => closeFixtureResources(active.map((client) => client.end())),
        () => owned.dispose(),
      );
    }
    for (const name of names) expect(await exists(name)).toBe(false);
    for (const target of targets) expect(await exists(target[2])).toBe(true);
    expect(await exists(preexisting)).toBe(true);
  });

  test('cleans up after an error without replacing the original failure', async () => {
    const owned = new FixtureDatabases();
    const name = await owned.create(admin);
    const work = async () => {
      try {
        throw Error('original provisioning failure');
      } finally {
        await reportFixtureCleanup(() => owned.dispose());
      }
    };
    await expect(work()).rejects.toThrow('original provisioning failure');
    expect(await exists(name)).toBe(false);
  });

  test('unknown targets and a pre-existing fixture-shaped database are protected', async () => {
    const owned = new FixtureDatabases();
    expect(() => owned.create(clientFor(targets[0], preexisting))).toThrow(
      'FIXTURE_DATABASE_TARGET_REFUSED',
    );
    expect(() => owned.create(admin, preexisting)).toThrow(
      'FIXTURE_DATABASE_TEMPLATE_REFUSED',
    );
    const name = await owned.create(admin);
    await admin.query(`ALTER DATABASE ${name} RESET lc_fixture.owner_token`);
    await expectOwnershipRefusal(owned.dispose());
    expect(await exists(name)).toBe(true);
    expect(await exists(preexisting)).toBe(true);
  });

  test('a same-name replacement with the old token is protected by its different OID', async () => {
    const owned = new FixtureDatabases();
    const name = await owned.create(admin);
    const { rows } = await admin.query<{ marker: string }>(
      `SELECT config AS marker FROM pg_db_role_setting s
         JOIN pg_database d ON d.oid=s.setdatabase,
         unnest(s.setconfig) config
       WHERE d.datname=$1 AND config LIKE 'lc_fixture.owner_token=%'`,
      [name],
    );
    const marker = rows[0].marker.split('=')[1];
    const quoted = admin.escapeIdentifier(name);
    await admin.query(
      `ALTER DATABASE ${quoted} RENAME TO ${admin.escapeIdentifier(name + '_old')}`,
    );
    await admin.query(`CREATE DATABASE ${quoted} OWNER lc_app_owner`);
    await admin.query(
      `ALTER DATABASE ${quoted} SET lc_fixture.owner_token TO ${admin.escapeLiteral(marker)}`,
    );
    await expectOwnershipRefusal(owned.dispose());
    expect(await exists(name)).toBe(true);
    expect(await exists(name + '_old')).toBe(true);
  });

  test('a busy database leaves other disposals independent and supports retry after disconnect', async () => {
    const owned = new FixtureDatabases();
    const other = new FixtureDatabases();
    const [name, otherName] = await Promise.all([
      owned.create(admin),
      other.create(admin),
    ]);
    const active = clientFor(targets[0], name);
    try {
      await active.connect();
      const blocked = expect(owned.dispose()).rejects.toThrow(
        'Fixture database cleanup failed',
      );
      const deadline = Date.now() + 2000;
      let dropping = false;
      while (!dropping && Date.now() < deadline) {
        const { rows } = await admin.query<{ dropping: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE application_name='synthetic-fixture-lifecycle'
               AND state='active' AND query=$1) AS dropping`,
          [`DROP DATABASE ${admin.escapeIdentifier(name)}`],
        );
        dropping = rows[0].dropping;
        if (!dropping) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(dropping).toBe(true);
      await other.dispose();
      expect(await exists(otherName)).toBe(false);
      await blocked;
      expect(await exists(name)).toBe(true);
      await expect(active.query('SELECT 1')).resolves.toBeDefined();
    } finally {
      await active.end();
    }
    await Promise.all([owned.dispose(), owned.dispose()]);
    expect(await exists(name)).toBe(false);
  });

  test('tracks an owned template clone through teardown', async () => {
    const owned = new FixtureDatabases();
    const source = await owned.create(admin);
    const clone = await owned.create(admin, source);
    await owned.dispose();
    expect(await exists(source)).toBe(false);
    expect(await exists(clone)).toBe(false);
  });

  test('preserves an explicit staging handoff and refuses a second retention slot', async () => {
    const kept = new FixtureDatabases('staging');
    const name = await kept.create(admin);
    kept.retainStaging();
    await kept.dispose();
    expect(await exists(name)).toBe(true);
    const other = new FixtureDatabases('staging');
    await expect(other.create(admin)).rejects.toThrow(
      'FIXTURE_STAGING_RETENTION_LIMIT',
    );
    await other.dispose();
    expect(await exists(name)).toBe(true);
  });
});
