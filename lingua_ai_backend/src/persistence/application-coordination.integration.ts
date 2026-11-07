// Explicit real PG fixture. This catalog intentionally cannot be a FoundationTx
// or production WriteTx catalog. No authority, object storage or real data.
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applicationPgConfig } from './pg-config';
import { ApplicationDatabase } from './application-database';
import { migrateApplication } from './application-migrations';
import { inspectApplicationReadiness } from './application-readiness';
import { captureFenceMetadata } from './coordination-contract';

jest.setTimeout(30000);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = '111111111111111111111111';
const V = '222222222222222222222222';
const identity = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
let name: string, root: Client;
let event: string, intent: string;
const clients: Client[] = [];
function password(role: string) {
  const value = process.env[`M3A_${role.toUpperCase()}_PASSWORD`] ?? '';
  if (!value.startsWith('synthetic-m3a-')) throw Error('SYNTHETIC_ONLY');
  return value;
}
function config(role: string) {
  const uri = new URL('postgresql://app-postgres/' + name);
  uri.username = 'lc_app_' + role;
  uri.password = password(role);
  return applicationPgConfig({
    APPLICATION_PG_MODE: 'foundation-test',
    APPLICATION_PG_DISPOSABLE: 'true',
    APPLICATION_DATABASE_URL: uri.toString(),
    APPLICATION_PG_ENVIRONMENT: identity.environment,
    APPLICATION_PG_STORAGE_IDENTITY: identity.storageIdentity,
    APPLICATION_PG_INSTANCE_ID: identity.databaseInstanceId,
  });
}
async function connect(role = 'runtime', database = name) {
  const client = new Client({
    host: 'app-postgres',
    database,
    user: 'lc_app_' + (role === 'admin' ? 'bootstrap' : role),
    password: password(role),
    application_name: 'synthetic-m4a-' + randomUUID(),
    connectionTimeoutMillis: 2000,
    statement_timeout: 10000,
    options: '-c search_path=pg_catalog -c timezone=UTC',
  });
  client.on('error', () => undefined);
  await client.connect();
  clients.push(client);
  return client;
}
const metadata = () =>
  captureFenceMetadata({
    dataTimelineId: A,
    authorityGeneration: '1',
    authorityRevision: '3',
    controlVersion: '0',
    storageIdentity: identity.storageIdentity,
    databaseInstanceId: identity.databaseInstanceId,
  });
const touch = (client: Client, value: unknown = metadata()) =>
  client.query<{ fence: string }>(
    'SELECT lc_app.m4a_touch_fence($1::jsonb) AS fence',
    [JSON.stringify(value)],
  );
const close = (
  client: Client,
  value: unknown = metadata(),
  id = event,
  operation = intent,
) =>
  client.query<{ version: string }>(
    'SELECT lc_app.m4a_close($1::jsonb,$2::uuid,$3::uuid) AS version',
    [JSON.stringify(value), id, operation],
  );
const control = async () =>
  (
    await root.query<Record<string, unknown>>(
      'SELECT * FROM lc_app.application_timeline_control',
    )
  ).rows[0];
async function blocked(client: Client) {
  const pid = (client as unknown as { processID: number }).processID;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const result = await root.query<Record<string, unknown>>(
      "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
      [pid],
    );
    if (result.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('REAL_LOCK_WAIT_NOT_OBSERVED');
}
beforeAll(async () => {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.APPLICATION_PG_ENVIRONMENT !== identity.environment
  )
    throw Error('EXPLICIT_DISPOSABLE_FIXTURE_REQUIRED');
  const bootstrap = await connect('admin', 'lc_app_m3a');
  name = 'lc_app_test_' + randomUUID().replaceAll('-', '');
  if (!/^lc_app_test_[0-9a-f]{32}$/.test(name)) throw Error('INVALID_FIXTURE');
  await bootstrap.query(`CREATE DATABASE ${name} OWNER lc_app_owner`);
  await bootstrap.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
  await bootstrap.query(
    `GRANT CONNECT ON DATABASE ${name} TO lc_app_migrator,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
  );
  const marker = JSON.stringify({
    purpose: 'language-coach-application-foundation',
    database: name,
    ...identity,
  });
  await bootstrap.query(`COMMENT ON DATABASE ${name} IS '${marker}'`);
  root = await connect('admin');
  await root.query<Record<string, unknown>>(
    'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
  );
  await migrateApplication(config('migrator'), {
    action: 'apply-isolated-application-schema',
    reference: 'synthetic-m4a-test',
    emptyTargetApproved: true,
    closedAndIsolated: true,
  });
  const probe = new ApplicationDatabase(config('probe'));
  try {
    expect((await inspectApplicationReadiness(probe)).counts).toEqual({
      tables: 17,
      indexes: 40,
      triggers: 7,
      domains: 8,
    });
  } finally {
    await probe.close();
  }
  await root.query<Record<string, unknown>>(
    readFileSync(
      '/workspace/deployment/application-postgres/coordination.fixture.sql',
      'utf8',
    ),
  );
  await root.query<Record<string, unknown>>(
    "INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,'One','one@example.invalid','synthetic'),($2,'Two','two@example.invalid','synthetic')",
    [U, V],
  );
  console.log(
    'M4A_REAL_PG',
    (await root.query<Record<string, unknown>>('SHOW server_version')).rows[0],
    'synthetic fixture only',
  );
});
beforeEach(async () => {
  event = randomUUID();
  intent = randomUUID();
  const initial = randomUUID();
  const initialIntent = randomUUID();
  await root.query<Record<string, unknown>>(
    `INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
    VALUES($1::lc_app.timeline_uuid,jsonb_build_object('eventId',$1::text,'action','initialize','targetTimelineId',$2::text),'initialize',$2::lc_app.timeline_uuid,0,'OPEN',clock_timestamp(),$3,2)`,
    [initial, A, initialIntent],
  );
  await root.query<Record<string, unknown>>(
    `INSERT INTO lc_app.application_timeline_control(singleton,data_timeline_id,write_state,control_version,fence_version,created_at,updated_at,last_event_id,authority_revision_floor,last_intent_id)
    VALUES('global',$1,'OPEN',0,0,clock_timestamp(),clock_timestamp(),$2,2,$3)
    ON CONFLICT(singleton) DO UPDATE SET data_timeline_id=$1,write_state='OPEN',control_version=0,fence_version=0,last_event_id=$2,authority_revision_floor=2,last_intent_id=$3`,
    [A, initial, initialIntent],
  );
  await root.query<Record<string, unknown>>(
    "UPDATE lc_app.users SET name=CASE id WHEN $1 THEN 'One' ELSE 'Two' END WHERE id IN ($1,$2)",
    [U, V],
  );
});
afterEach(async () => {
  const owned = clients.filter((client) => client !== root);
  await Promise.all(owned.map((client) => client.end().catch(() => undefined)));
  for (const client of owned) clients.splice(clients.indexOf(client), 1);
});
afterAll(async () => {
  await Promise.all(
    clients.splice(0).map((client) => client.end().catch(() => undefined)),
  );
});

describe('isolated app fence and CLOSE on real PostgreSQL', () => {
  it('rejects control inconsistent with retained immutable event evidence', async () => {
    await root.query<Record<string, unknown>>(
      'UPDATE lc_app.application_timeline_control SET control_version=1',
    );
    await expect(
      touch(await connect(), { ...metadata(), controlVersion: '1' }),
    ).rejects.toMatchObject({ message: 'STALE_OR_CLOSED_FENCE' });
  });
  it('changes no M3 manifest and rejects experimental catalog in FoundationTx', async () => {
    const db = new ApplicationDatabase(config('runtime'));
    try {
      expect(await db.health()).toBe(false);
    } finally {
      await db.close();
    }
  });
  it('touch and domain change roll back together on callback failure', async () => {
    const client = await connect();
    await client.query('BEGIN');
    await touch(client);
    await client.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
      'abort',
      U,
    ]);
    await client.query('ROLLBACK');
    expect((await control()).fence_version).toBe('0');
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [U],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  it('serializes concurrent writers before owner locks with no lost update', async () => {
    const first = await connect(),
      second = await connect();
    await first.query('BEGIN');
    await second.query('BEGIN');
    await touch(first);
    const waiting = touch(second);
    await blocked(second);
    await first.query('COMMIT');
    await waiting;
    await second.query('COMMIT');
    expect((await control()).fence_version).toBe('2');
  });
  it('CLOSE waits for admitted writer commit and rejects later writes', async () => {
    const writer = await connect(),
      operator = await connect('operator');
    await writer.query('BEGIN');
    await touch(writer);
    await writer.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
      'committed-before-close',
      U,
    ]);
    const pending = close(operator);
    await blocked(operator);
    expect((await control()).write_state).toBe('OPEN');
    await writer.query('COMMIT');
    await pending;
    await expect(touch(writer)).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
    expect((await control()).fence_version).toBe('1');
    expect((await control()).write_state).toBe('CLOSED');
  });
  it('writer waiting behind CLOSE rechecks current state after lock acquisition', async () => {
    const writer = await connect(),
      operator = await connect('operator');
    await operator.query('BEGIN');
    await close(operator);
    const pending = touch(writer);
    const outcome = pending.catch((error: unknown) => error);
    await blocked(writer);
    await operator.query('COMMIT');
    await expect(outcome).resolves.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
    expect((await control()).fence_version).toBe('0');
  });
  it('operator rollback releases blocked writer without a phantom barrier', async () => {
    const writer = await connect(),
      operator = await connect('operator');
    await operator.query('BEGIN');
    await close(operator);
    const waiting = touch(writer);
    await blocked(writer);
    await operator.query('ROLLBACK');
    await waiting;
    expect((await control()).write_state).toBe('OPEN');
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT 1 FROM lc_app.application_timeline_events WHERE event_id=$1',
          [event],
        )
      ).rowCount,
    ).toBe(0);
  });
  it.each([
    null,
    {},
    { ...metadata(), authorityGeneration: '0' },
    { ...metadata(), authorityRevision: '03' },
    { ...metadata(), controlVersion: 0 },
    { ...metadata(), dataTimelineId: "'; DROP TABLE lc_app.users;--" },
    { ...metadata(), authorityRevision: '9007199254740991' },
    { ...metadata(), extra: true },
  ])(
    'rejects incorrect or missing fencing metadata %# before mutation',
    async (value) => {
      const client = await connect();
      await expect(touch(client, value)).rejects.toMatchObject({
        message: 'INVALID_FENCE_METADATA',
      });
      expect((await control()).fence_version).toBe('0');
    },
  );
  it.each([
    { ...metadata(), dataTimelineId: B },
    { ...metadata(), controlVersion: '1' },
    { ...metadata(), authorityRevision: '1' },
    { ...metadata(), storageIdentity: 'synthetic-other' },
    { ...metadata(), databaseInstanceId: B },
  ])('rejects stale or wrong-store fencing metadata %#', async (value) => {
    await expect(touch(await connect(), value)).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
  });
  it('rejects unbound and exhausted app control without partial increments', async () => {
    const client = await connect();
    const initialIntent = (await control()).last_intent_id as string;
    await root.query<Record<string, unknown>>(
      'UPDATE lc_app.application_timeline_control SET last_intent_id=NULL',
    );
    await expect(touch(client)).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
    await root.query<Record<string, unknown>>(
      'UPDATE lc_app.application_timeline_control SET last_intent_id=$1,fence_version=9007199254740990',
      [initialIntent],
    );
    await expect(touch(client)).rejects.toMatchObject({
      message: 'FENCE_EXHAUSTED',
    });
  });
  it('caught SQL fence error leaves explicit transaction aborted', async () => {
    const client = await connect();
    await client.query('BEGIN');
    await touch(client, { ...metadata(), dataTimelineId: B }).catch(
      () => undefined,
    );
    await expect(
      client.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
        'escaped',
        U,
      ]),
    ).rejects.toMatchObject({ code: '25P02' });
    expect((await client.query('COMMIT')).command).toBe('ROLLBACK');
  });
  it('same CLOSE replay is exact and immutable; altered retries refuse', async () => {
    const operator = await connect('operator');
    expect((await close(operator)).rows[0].version).toBe('1');
    expect((await close(operator)).rows[0].version).toBe('1');
    await expect(
      close(operator, { ...metadata(), authorityGeneration: '2' }),
    ).rejects.toMatchObject({ message: 'CONTROL_REPLAY_CONFLICT' });
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT 1 FROM lc_app.application_timeline_events WHERE event_id=$1',
          [event],
        )
      ).rowCount,
    ).toBe(1);
    await expect(
      root.query<Record<string, unknown>>(
        'DELETE FROM lc_app.application_timeline_events WHERE event_id=$1',
        [event],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('a superseded CLOSE event cannot repair newer control', async () => {
    const operator = await connect('operator');
    await close(operator);
    await root.query<Record<string, unknown>>(
      'UPDATE lc_app.application_timeline_control SET control_version=2',
    );
    await expect(close(operator)).rejects.toMatchObject({
      message: 'STALE_CONTROL',
    });
  });
  it('runtime cannot CLOSE or directly modify control/history; operator cannot touch', async () => {
    const runtime = await connect(),
      operator = await connect('operator');
    await expect(close(runtime)).rejects.toMatchObject({ code: '42501' });
    await expect(touch(operator)).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        "UPDATE lc_app.application_timeline_control SET write_state='OPEN'",
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      operator.query('DELETE FROM lc_app.application_timeline_events'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('SELECT lc_app.m4a_validate_metadata($1)', [
        JSON.stringify(metadata()),
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('bounded lock timeout rolls back and leaves the next connection usable', async () => {
    const holder = await connect(),
      waiter = await connect();
    await holder.query('BEGIN');
    await touch(holder);
    await waiter.query('BEGIN');
    await waiter.query("SET LOCAL lock_timeout='100ms'");
    await expect(touch(waiter)).rejects.toMatchObject({ code: '55P03' });
    await waiter.query('ROLLBACK');
    await holder.query('ROLLBACK');
    await touch(waiter);
    expect((await control()).fence_version).toBe('1');
  });
  it('connection death rolls back domain and fence; reconnect needs fresh state', async () => {
    const writer = await connect();
    await writer.query('BEGIN');
    await touch(writer);
    await writer.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
      'not-committed',
      U,
    ]);
    await root.query<Record<string, unknown>>(
      'SELECT pg_terminate_backend($1)',
      [(writer as unknown as { processID: number }).processID],
    );
    await expect(writer.query('COMMIT')).rejects.toBeDefined();
    const fresh = await connect();
    await touch(fresh);
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [U],
        )
      ).rows[0].name,
    ).toBe('One');
    expect((await control()).fence_version).toBe('1');
  });
  it('ordered owner acquisition succeeds and reversed order really deadlocks without A0', async () => {
    const first = await connect(),
      second = await connect();
    await first.query('BEGIN');
    await second.query('BEGIN');
    await first.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      U,
    ]);
    await second.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      V,
    ]);
    const a = first.query(
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [V],
    );
    const aResult = a.catch((error: unknown) => error);
    await blocked(first);
    const bResult = second
      .query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [U])
      .catch((error: unknown) => error);
    const outcomes = await Promise.all([aResult, bResult]);
    expect(
      outcomes.filter(
        (value: unknown) => (value as { code?: string }).code === '40P01',
      ),
    ).toHaveLength(1);
    await first.query('ROLLBACK');
    await second.query('ROLLBACK');
    await first.query('BEGIN');
    await second.query('BEGIN');
    await first.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      U,
    ]);
    const wait = second.query(
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [U],
    );
    await blocked(second);
    await first.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      V,
    ]);
    await first.query('COMMIT');
    await wait;
    await second.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      V,
    ]);
    await second.query('COMMIT');
  });
  it('authority/app partial-failure is a simulation, not cross-database proof', async () => {
    // Simulated independently observed authority CLOSED is not consulted by SQL.
    // This intentionally proves why the app-only function cannot authorize work.
    const simulatedAuthority = Object.freeze({
      mode: 'CLOSED',
      generation: '2',
    });
    expect(simulatedAuthority.mode).toBe('CLOSED');
    await touch(await connect());
    expect((await control()).write_state).toBe('OPEN');
    await close(await connect('operator'));
    await expect(touch(await connect())).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
  });
  it('CLOSE evidence persists across client/process-session restart', async () => {
    const operator = await connect('operator');
    await close(operator);
    await operator.end();
    const restarted = await connect('operator');
    expect((await close(restarted)).rows[0].version).toBe('1');
    await expect(touch(await connect())).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
  });
  it('failed immutable event INSERT cannot expose a partial CLOSE', async () => {
    const before = await control();
    await root.query<Record<string, unknown>>(
      "ALTER TABLE lc_app.application_timeline_events ADD CONSTRAINT m4a_fault CHECK(action<>'close') NOT VALID",
    );
    try {
      await expect(close(await connect('operator'))).rejects.toMatchObject({
        code: '23514',
      });
      expect(await control()).toEqual(before);
      expect(
        (
          await root.query<Record<string, unknown>>(
            'SELECT 1 FROM lc_app.application_timeline_events WHERE event_id=$1',
            [event],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await root.query<Record<string, unknown>>(
        'ALTER TABLE lc_app.application_timeline_events DROP CONSTRAINT m4a_fault',
      );
    }
  });
  it('failed control UPDATE also rolls back its already inserted evidence', async () => {
    const before = await control();
    await root.query<Record<string, unknown>>(
      "ALTER TABLE lc_app.application_timeline_control ADD CONSTRAINT m4a_fault CHECK(write_state<>'CLOSED') NOT VALID",
    );
    try {
      await expect(close(await connect('operator'))).rejects.toMatchObject({
        code: '23514',
      });
      expect(await control()).toEqual(before);
      expect(
        (
          await root.query<Record<string, unknown>>(
            'SELECT 1 FROM lc_app.application_timeline_events WHERE event_id=$1',
            [event],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await root.query<Record<string, unknown>>(
        'ALTER TABLE lc_app.application_timeline_control DROP CONSTRAINT m4a_fault',
      );
    }
  });
  it('old timeline cannot mutate a synthetic newly installed lineage', async () => {
    // Administrator-only synthetic setup, NOT a validated authority INSTALL.
    const initial = (await control()).last_event_id as string;
    const next = randomUUID();
    await root.query<Record<string, unknown>>(
      `INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
      SELECT $1::lc_app.timeline_uuid,jsonb_build_object('eventId',$1::text,'action','install-timeline','targetTimelineId',$2::text),'install-timeline',$2::lc_app.timeline_uuid,1,'OPEN',clock_timestamp(),intent_id,authority_revision FROM lc_app.application_timeline_events WHERE event_id=$3`,
      [next, B, initial],
    );
    await root.query<Record<string, unknown>>(
      'UPDATE lc_app.application_timeline_control SET data_timeline_id=$1,control_version=1,last_event_id=$2',
      [B, next],
    );
    await expect(touch(await connect())).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
    await touch(await connect(), {
      ...metadata(),
      dataTimelineId: B,
      controlVersion: '1',
    });
    expect((await control()).fence_version).toBe('1');
  });
  it('missing control refuses without recreating state or rewriting evidence', async () => {
    const count = (
      await root.query<Record<string, unknown>>(
        'SELECT count(*) FROM lc_app.application_timeline_events',
      )
    ).rows[0].count as string;
    await root.query<Record<string, unknown>>(
      'DELETE FROM lc_app.application_timeline_control',
    );
    await expect(touch(await connect())).rejects.toMatchObject({
      message: 'STALE_OR_CLOSED_FENCE',
    });
    await expect(close(await connect('operator'))).rejects.toMatchObject({
      message: 'STALE_CONTROL',
    });
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT count(*) FROM lc_app.application_timeline_events',
        )
      ).rows[0].count,
    ).toBe(count);
  });
  it('parameterized malicious control metadata never executes SQL', async () => {
    await expect(
      close(await connect('operator'), {
        ...metadata(),
        storageIdentity: "'; DELETE FROM lc_app.users;--",
      }),
    ).rejects.toMatchObject({ message: 'INVALID_FENCE_METADATA' });
    expect(
      (
        await root.query<Record<string, unknown>>(
          'SELECT count(*) FROM lc_app.users',
        )
      ).rows[0].count,
    ).toBe('2');
  });
  it('local fence observations cannot validate an independently advanced generation', async () => {
    // No independent authority connection exists: valid-shaped forged generation
    // is accepted locally. A regression documenting the exact safety boundary.
    await touch(await connect(), { ...metadata(), authorityGeneration: '99' });
    expect((await control()).fence_version).toBe('1');
  });
});
