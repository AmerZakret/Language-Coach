import { Client } from 'pg';
import { FixtureDatabases } from './fixture-databases.test-support';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import type { FoundationTx } from './application-transaction';
import {
  createDisposableChat,
  type ChatSendInput,
  type SyntheticChatEffects,
} from './chat.repositories';
import {
  chatRequestHash,
  type ChatTestAdmission,
  type ChatOperationType,
} from './chat-receipts.repository';
import {
  chatMessageFields,
  chatBarrierFields,
  chatReceiptFields,
  nextChatId,
} from './chat-mapping';
import { type Field, mapDomainRow } from './domain-row-mapping';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import {
  CHAT_NOW,
  CHAT_OWNER,
  CHAT_OTHER,
  CHAT_TIMELINE,
  chatContract,
  syntheticReply,
} from './chat-contract.test-support';

type Raw = Record<string, unknown>;
const corpus = JSON.parse(
  readFileSync('/workspace/b4-mongo-parity.json', 'utf8'),
) as {
  source: string;
  contract: unknown;
  calls: number;
  hash: string;
  historyRows: Raw[];
  history: unknown;
  nullHistory: unknown;
  barrierRows: Raw[];
  legacyClear: unknown;
  legacyBarriers: unknown;
};
const identity = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
const pools: ApplicationDatabase[] = [];
let admin: Client, name: string;
function password(role: string) {
  const value = process.env[`M3A_${role.toUpperCase()}_PASSWORD`] ?? '';
  if (!value.startsWith('synthetic-m3a-'))
    throw Error('Synthetic fixture required');
  return value;
}
function config(extra: NodeJS.ProcessEnv = {}) {
  const url = new URL('postgresql://app-postgres/' + name);
  url.username = 'lc_app_runtime';
  url.password = password('runtime');
  return applicationPgConfig({
    APPLICATION_PG_MODE: 'foundation-test',
    APPLICATION_PG_DISPOSABLE: 'true',
    APPLICATION_DATABASE_URL: url.toString(),
    APPLICATION_PG_ENVIRONMENT: identity.environment,
    APPLICATION_PG_STORAGE_IDENTITY: identity.storageIdentity,
    APPLICATION_PG_INSTANCE_ID: identity.databaseInstanceId,
    ...extra,
  });
}
function repositories(
  extra: NodeJS.ProcessEnv = {},
  generate: SyntheticChatEffects['generateReply'] = syntheticReply,
) {
  const db = new ApplicationDatabase(config(extra));
  pools.push(db);
  let calls = 0;
  return {
    db,
    calls: () => calls,
    ...createDisposableChat(db, 'synthetic-chat-tests', {
      now: () => new Date(CHAT_NOW),
      generateReply: (message, language, target) => {
        calls++;
        return generate(message, language, target);
      },
    }),
  };
}
const input: ChatSendInput = {
  message: 'hello',
  language: 'en',
  targetLanguage: 'en',
};
const options = (operationId: string): ChatTestAdmission => ({
  operationId,
  dataTimelineId: CHAT_TIMELINE,
});
const send = (
  r: ReturnType<typeof repositories>,
  owner: string,
  key: string = randomUUID(),
  body: ChatSendInput = input,
) => r.transactions.run((tx) => r.chat.send(tx, owner, body, options(key)));
const clear = (
  r: ReturnType<typeof repositories>,
  owner: string,
  key: string = randomUUID(),
  language = 'en',
) =>
  r.transactions.run((tx) => r.chat.clear(tx, owner, language, options(key)));
const history = (
  r: ReturnType<typeof repositories>,
  owner: string,
  language = 'en',
) =>
  r.transactions.run((tx) => r.chat.getHistory(tx, owner, language), {
    readOnly: true,
  });
const barrier = (
  r: ReturnType<typeof repositories>,
  owner: string,
  language = 'en',
) =>
  r.transactions.run((tx) => r.chat.getBarrier(tx, owner, language), {
    readOnly: true,
  });
const receipt = (
  r: ReturnType<typeof repositories>,
  owner: string,
  key: string,
  type: ChatOperationType = 'ai-send',
) =>
  r.transactions.run((tx) => r.receipts.findReceipt(tx, owner, type, key), {
    readOnly: true,
  });
async function owner(id = nextChatId()) {
  await admin.query(
    'INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,$2,$3,$4)',
    [
      id,
      'Synthetic chat owner',
      id + '@example.invalid',
      randomBytes(32).toString('hex'),
    ],
  );
  return id;
}
// Fixture admission only; all table and field identifiers are fixed local constants.
async function admit(kind: 'messages' | 'barriers' | 'receipts', raw: Raw) {
  const table =
    kind === 'messages'
      ? 'lc_app.chat_messages'
      : kind === 'barriers'
        ? 'lc_app.chat_barriers'
        : 'lc_app.mutation_receipts';
  const fields: readonly Field[] =
    kind === 'messages'
      ? chatMessageFields
      : kind === 'barriers'
        ? chatBarrierFields
        : chatReceiptFields;
  const values: unknown[] = fields.map(([field, , type]) => {
    const value = raw[field];
    if (value === undefined || value === null) return null;
    if (type === 'text') return encodePayloadText(value as string);
    if (type === 'date') return new Date(value as string);
    if (type === 'json') return JSON.stringify(mapPayloadJson(value));
    return value;
  });
  values.push(
    JSON.stringify({
      v: 1,
      absent: fields.filter(([f]) => !Object.hasOwn(raw, f)).map(([f]) => f),
      null: fields.filter(([f]) => raw[f] === null).map(([f]) => f),
      bsonTypes: {},
      defaultProjection: [],
    }),
  );
  await admin.query(
    `INSERT INTO ${table}(${fields.map(([, c]) => c).join(',')},legacy_meta) VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')})`,
    values,
  );
}
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
async function waitForLock() {
  for (let i = 0; i < 400; i++) {
    if (
      (
        await admin.query(
          'SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND usename=$2 AND wait_event_type=$3',
          [name, 'lc_app_runtime', 'Lock'],
        )
      ).rowCount
    )
      return;
    await delay(10);
  }
  throw Error('No real lock contention observed');
}
const fixtureDatabases = new FixtureDatabases();

beforeAll(async () => {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    corpus.source !== 'synthetic-mongo-chat-v1'
  )
    throw Error('Explicit synthetic oracle required');
  const root = new Client({
    host: 'app-postgres',
    user: 'lc_app_bootstrap',
    password: password('admin'),
    database: 'lc_app_m3a',
    connectionTimeoutMillis: 1000,
    statement_timeout: 5000,
  });
  await root.connect();
  try {
    expect(
      (await root.query<{ server_version: string }>('SHOW server_version'))
        .rows[0].server_version,
    ).toMatch(/^17\.9\b/);
    name = await fixtureDatabases.create(root);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    await root.query(
      `GRANT CONNECT ON DATABASE ${name} TO lc_app_migrator,lc_app_runtime,lc_app_reference,lc_app_probe,lc_app_operator,lc_app_audit`,
    );
    const marker = JSON.stringify({
      purpose: 'language-coach-application-foundation',
      database: name,
      ...identity,
    });
    await root.query(`COMMENT ON DATABASE ${name} IS '${marker}'`);
  } finally {
    await root.end();
  }
  admin = new Client({
    host: 'app-postgres',
    user: 'lc_app_bootstrap',
    password: password('admin'),
    database: name,
    connectionTimeoutMillis: 1000,
    statement_timeout: 5000,
  });
  admin.on('error', () => undefined);
  await admin.connect();
  await admin.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
  );
  const url = new URL('postgresql://app-postgres/' + name);
  url.username = 'lc_app_migrator';
  url.password = password('migrator');
  await migrateApplication(
    config({ APPLICATION_DATABASE_URL: url.toString() }),
    {
      action: 'apply-isolated-application-schema',
      reference: 'synthetic-b4-chat',
      emptyTargetApproved: true,
      closedAndIsolated: true,
    },
  );
  await owner(CHAT_OWNER);
  await owner(CHAT_OTHER);
  console.log('REAL B4 POSTGRESQL 17.9, database', name);
}, 60000);
afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(pools.splice(0).map((db) => db.close()));
});
afterAll(async () => {
  try {
    await admin?.end();
  } finally {
    await fixtureDatabases.dispose();
  }
});

describe('inactive chat repositories on real PostgreSQL', () => {
  jest.setTimeout(60000);
  it('matches actual Mongo pair/barrier persistence, frozen JSON replay and canonical hash', async () => {
    const r = repositories();
    const result = await chatContract({
      send: (id, body, key) => send(r, id, key, body),
      clear: (id, language, key) => clear(r, id, key, language),
      history: (id, language) => history(r, id, language),
      barrier: (id, language) => barrier(r, id, language),
    });
    expect(result).toEqual(corpus.contract);
    expect(r.calls()).toBe(corpus.calls);
    expect((await receipt(r, CHAT_OWNER, 'send'))?.requestHash).toBe(
      corpus.hash,
    );
  });
  it('matches exact latest-50 timestamp/ID ties, aliases, half-pairs and missing/null dates', async () => {
    const r = repositories();
    await admin.query('DELETE FROM lc_app.chat_messages WHERE user_id=$1', [
      CHAT_OTHER,
    ]);
    for (const row of corpus.historyRows) await admit('messages', row);
    expect(
      JSON.parse(JSON.stringify(await history(r, CHAT_OTHER))) as unknown,
    ).toEqual(corpus.history);
    await admin.query(
      'DELETE FROM lc_app.chat_messages WHERE user_id=$1 AND created_at IS NOT NULL',
      [CHAT_OTHER],
    );
    expect(
      JSON.parse(JSON.stringify(await history(r, CHAT_OTHER))) as unknown,
    ).toEqual(corpus.nullHistory);
  });
  it('matches legacy missing revision without inventing version or touching alias barrier', async () => {
    const r = repositories();
    await admin.query('DELETE FROM lc_app.chat_messages WHERE user_id=$1', [
      CHAT_OTHER,
    ]);
    await admin.query('DELETE FROM lc_app.chat_barriers WHERE user_id=$1', [
      CHAT_OTHER,
    ]);
    for (const row of corpus.barrierRows) await admit('barriers', row);
    expect(await clear(r, CHAT_OTHER, 'legacy-clear')).toEqual(
      corpus.legacyClear,
    );
    const stored = (
      await admin.query<Raw>(
        'SELECT * FROM lc_app.chat_barriers WHERE user_id=$1 ORDER BY id',
        [CHAT_OTHER],
      )
    ).rows.map((row) => mapDomainRow(row, chatBarrierFields));
    expect(stored).toEqual(corpus.legacyBarriers);
  });
  it('six concurrent same-key sends persist exactly one pair, barrier and frozen receipt', async () => {
    const r = repositories(),
      id = await owner();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => send(r, id, 'same')),
    );
    expect(
      results.every((x) => JSON.stringify(x) === JSON.stringify(results[0])),
    ).toBe(true);
    expect(await history(r, id)).toHaveLength(2);
    expect(await barrier(r, id)).toMatchObject({ revision: 1, __v: 0 });
    expect(r.calls()).toBe(1);
    expect(
      (
        await admin.query(
          'SELECT 1 FROM lc_app.mutation_receipts WHERE user_id=$1',
          [id],
        )
      ).rowCount,
    ).toBe(1);
  });
  it('distinct concurrent send keys retain all complete pairs and barrier increments', async () => {
    const r = repositories(),
      id = await owner();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        send(r, id, 'key-' + i, { ...input, message: 'message-' + i }),
      ),
    );
    const rows = await history(r, id);
    expect(rows).toHaveLength(12);
    expect(await barrier(r, id)).toMatchObject({ revision: 6 });
    expect(r.calls()).toBe(6);
    for (let i = 0; i < 6; i++)
      expect(
        rows.filter((x) => x.message.includes('message-' + i)),
      ).toHaveLength(2);
  });
  it('concurrent changed-payload replay conflicts after the first owner-locked winner', async () => {
    const entered = gate(),
      release = gate();
    const r = repositories({}, async (...args) => {
        entered.open();
        await release.promise;
        return syntheticReply(...args);
      }),
      id = await owner();
    const first = send(r, id, 'key');
    await entered.promise;
    const second = send(r, id, 'key', { ...input, message: 'changed' });
    const checked = expect(second).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      status: 409,
    });
    try {
      await waitForLock();
    } finally {
      release.open();
    }
    await first;
    await checked;
    expect(r.calls()).toBe(1);
    expect(await barrier(r, id)).toMatchObject({ revision: 1 });
  });
  it.each([true, false])(
    'send/clear serialize into whole pairs in both acquisition orders (clear first=%s)',
    async (clearFirst) => {
      const r = repositories(),
        id = await owner(),
        entered = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        const result = clearFirst
          ? await r.chat.clear(tx, id, 'en', options('clear'))
          : await r.chat.send(tx, id, input, options('send'));
        entered.open();
        await release.promise;
        return result;
      });
      await entered.promise;
      const second = clearFirst ? send(r, id, 'send') : clear(r, id, 'clear');
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await Promise.all([first, second]);
      expect(await history(r, id)).toHaveLength(clearFirst ? 2 : 0);
      expect(await barrier(r, id)).toMatchObject({ revision: 2 });
      await send(r, id, 'send');
      await clear(r, id, 'clear');
      expect(await history(r, id)).toHaveLength(clearFirst ? 2 : 0);
      expect(r.calls()).toBe(1);
    },
  );
  it('competing clears count each deleted message once; frozen results survive later sends', async () => {
    const r = repositories(),
      id = await owner();
    await send(r, id, 'seed');
    const results = await Promise.all([
      clear(r, id, 'one'),
      clear(r, id, 'two'),
    ]);
    expect(
      results.map((x) => (x as { deletedCount: number }).deletedCount).sort(),
    ).toEqual([0, 2]);
    expect(await barrier(r, id)).toMatchObject({ revision: 3 });
    await send(r, id, 'later');
    expect(await clear(r, id, 'one')).toEqual(results[0]);
    expect(await clear(r, id, 'two')).toEqual(results[1]);
    expect(await history(r, id)).toHaveLength(2);
  });
  it('duplicate clear keys increment once and return the original deleted count', async () => {
    const r = repositories(),
      id = await owner();
    await send(r, id, 'seed');
    const results = await Promise.all(
      Array.from({ length: 4 }, () => clear(r, id, 'same')),
    );
    expect(results).toEqual(Array(4).fill({ success: true, deletedCount: 2 }));
    expect(await barrier(r, id)).toMatchObject({ revision: 2 });
  });
  it.each(['send', 'clear'] as const)(
    'callback abort rolls back %s, barrier and receipt',
    async (kind) => {
      const r = repositories(),
        id = await owner();
      if (kind === 'clear') await send(r, id, 'seed');
      await expect(
        r.transactions.run(async (tx) => {
          if (kind === 'send')
            await r.chat.send(tx, id, input, options('abort'));
          else await r.chat.clear(tx, id, 'en', options('abort'));
          throw Error('Synthetic abort');
        }),
      ).rejects.toMatchObject({ category: 'DATABASE' });
      expect(await history(r, id)).toHaveLength(kind === 'clear' ? 2 : 0);
      if (kind === 'clear')
        expect(await barrier(r, id)).toMatchObject({ revision: 1 });
      if (kind === 'send') expect(await barrier(r, id)).toBeNull();
      expect(
        await receipt(r, id, 'abort', kind === 'send' ? 'ai-send' : 'ai-clear'),
      ).toBeNull();
    },
  );
  it('real assistant constraint failure rolls back the first message and barrier', async () => {
    const r = repositories(),
      id = await owner();
    const query = r.transactions.query.bind(
      r.transactions,
    ) as typeof r.transactions.query;
    const fault = jest
      .spyOn(r.transactions, 'query')
      .mockImplementation((tx, sql, values = []) =>
        query(
          tx,
          sql,
          sql.includes('INSERT INTO lc_app.chat_messages') &&
            values[3] === 'assistant'
            ? values.map((value, index) => (index === 3 ? 'system' : value))
            : values,
        ),
      );
    try {
      await expect(
        send(r, id, 'fault', { ...input, message: 'assistant fault' }),
      ).rejects.toMatchObject({ category: 'CHECK', sqlState: '23514' });
    } finally {
      fault.mockRestore();
    }
    expect(await history(r, id)).toEqual([]);
    expect(await barrier(r, id)).toBeNull();
    expect(await receipt(r, id, 'fault')).toBeNull();
    await send(r, id, 'fault', { ...input, message: 'assistant fault' });
    expect(await history(r, id)).toHaveLength(2);
  });
  it.each(['send', 'clear'] as const)(
    'receipt SQL failure rolls back the complete %s effect',
    async (kind) => {
      const r = repositories(),
        id = await owner();
      if (kind === 'clear') await send(r, id, 'seed');
      const query = r.transactions.query.bind(
        r.transactions,
      ) as typeof r.transactions.query;
      const fault = jest
        .spyOn(r.transactions, 'query')
        .mockImplementation((tx, sql, values = []) =>
          query(
            tx,
            sql,
            sql.includes('INSERT INTO lc_app.mutation_receipts')
              ? values.map((value, index) =>
                  index === 4 ? 'invalid-hash' : value,
                )
              : values,
          ),
        );
      try {
        await expect(
          kind === 'send'
            ? send(r, id, 'fault.receipt')
            : clear(r, id, 'fault.receipt'),
        ).rejects.toMatchObject({ category: 'CHECK', sqlState: '23514' });
      } finally {
        fault.mockRestore();
      }
      expect(await history(r, id)).toHaveLength(kind === 'clear' ? 2 : 0);
      expect(
        await receipt(
          r,
          id,
          'fault.receipt',
          kind === 'send' ? 'ai-send' : 'ai-clear',
        ),
      ).toBeNull();
      if (kind === 'clear')
        expect(await barrier(r, id)).toMatchObject({ revision: 1 });
      else expect(await barrier(r, id)).toBeNull();
    },
  );
  it.each([null, Number.MAX_SAFE_INTEGER])(
    'invalid legacy barrier revision %s fails before provider work',
    async (revision) => {
      const r = repositories(),
        id = await owner();
      await admit('barriers', {
        _id: nextChatId(),
        userId: id,
        targetLanguage: 'en',
        revision,
      });
      await expect(send(r, id, 'bad')).rejects.toMatchObject({
        category: 'CHECK',
      });
      expect(r.calls()).toBe(0);
      expect(await barrier(r, id)).toMatchObject({ revision });
      expect(await receipt(r, id, 'bad')).toBeNull();
    },
  );
  it('owner and language scopes isolate history, barrier counters and frozen keys', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner();
    await send(r, a, 'same');
    await send(r, b, 'same');
    await send(r, a, 'german', { ...input, targetLanguage: 'de' });
    await clear(r, a, 'clear');
    expect(await history(r, a)).toEqual([]);
    expect(await history(r, b)).toHaveLength(2);
    expect(await history(r, a, 'de')).toHaveLength(2);
    expect((await receipt(r, a, 'same'))?.userId).toBe(a);
    expect((await receipt(r, b, 'same'))?.userId).toBe(b);
    await expect(
      send(r, a, 'same', { ...input, targetLanguage: 'de' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(history(r, "' OR 1=1 --")).rejects.toMatchObject({
      code: 'AUTHENTICATED_USER_NOT_FOUND',
    });
  });
  it('missing principals cannot read or mutate another owner and produce no effects', async () => {
    const r = repositories(),
      id = nextChatId();
    for (const work of [
      () => send(r, id),
      () => clear(r, id),
      () => history(r, id),
      () => barrier(r, id),
    ])
      await expect(work()).rejects.toMatchObject({
        code: 'AUTHENTICATED_USER_NOT_FOUND',
        status: 404,
      });
    expect(r.calls()).toBe(0);
  });
  it('same owner/key can name send and clear independently, but a changed hash cannot replay', async () => {
    const r = repositories(),
      id = await owner();
    await send(r, id, 'same');
    await clear(r, id, 'same');
    expect(await barrier(r, id)).toMatchObject({ revision: 2 });
    await expect(
      send(r, id, 'same', { ...input, language: 'tr' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(clear(r, id, 'same', 'de')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
  });
  it.each([
    '',
    undefined,
    'bad key',
    "'; DROP TABLE lc_app.users;--",
    'x'.repeat(129),
  ])('rejects invalid operation key %s without provider work', async (key) => {
    const r = repositories(),
      id = await owner();
    await expect(
      r.transactions.run((tx) =>
        r.chat.send(tx, id, input, {
          ...options('x'),
          operationId: key as string,
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_OPERATION_ID', status: 400 });
    expect(r.calls()).toBe(0);
    expect(await barrier(r, id)).toBeNull();
  });
  it.each([
    { message: '' },
    { message: 'x'.repeat(501) },
    { language: 'de' },
    { targetLanguage: null },
    { targetLanguage: 'invalid' },
    { role: 'assistant' },
    { userId: CHAT_OTHER },
  ])('rejects invalid or overposted DTO %j', async (patch) => {
    const r = repositories(),
      id = await owner();
    await expect(
      send(r, id, 'invalid', { ...input, ...patch } as ChatSendInput),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(r.calls()).toBe(0);
    expect(await history(r, id)).toEqual([]);
  });
  it('rejects accessor/symbol/prototype input without invoking it', async () => {
    const r = repositories(),
      id = await owner(),
      getter = jest.fn(() => 'hostile');
    const accessor = { ...input };
    Object.defineProperty(accessor, 'message', { get: getter });
    const inherited = { ...input };
    Object.setPrototypeOf(inherited, { userId: CHAT_OTHER });
    for (const body of [accessor, { ...input, [Symbol('x')]: 'x' }, inherited])
      await expect(send(r, id, 'bad', body)).rejects.toMatchObject({
        category: 'CHECK',
      });
    expect(getter).not.toHaveBeenCalled();
    expect(r.calls()).toBe(0);
  });
  it('captures mutable input, admission and effects before waits; returned JSON never aliases stored receipts', async () => {
    const r = repositories(),
      id = await owner(),
      held = gate(),
      release = gate();
    const holder = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await held.promise;
    const body = { ...input },
      admission = options('captured');
    const pending = r.transactions.run((tx) =>
      r.chat.send(tx, id, body, admission),
    );
    try {
      await waitForLock();
      body.message = 'changed';
      body.targetLanguage = 'de';
      admission.operationId = 'changed';
      admission.dataTimelineId = '22222222-2222-4222-8222-222222222222';
    } finally {
      release.open();
    }
    await holder;
    const result = (await pending) as { userMessage: { message: string } };
    expect(result.userMessage.message).toBe('hello');
    result.userMessage.message = 'mutated output';
    expect(await receipt(r, id, 'changed')).toBeNull();
    expect((await receipt(r, id, 'captured'))?.requestHash).toBe(
      chatRequestHash({
        message: 'hello',
        language: 'en',
        targetLanguage: 'en',
      }),
    );
    expect(await send(r, id, 'captured')).toMatchObject({
      userMessage: { message: 'hello' },
    });
    expect(await history(r, id, 'de')).toEqual([]);
  });
  it('snapshots nested low-level receipt input before owner lock and limits its type to selected chat scope', async () => {
    const r = repositories(),
      id = await owner(),
      held = gate(),
      release = gate();
    const holder = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await held.promise;
    const evidence = {
      operationType: 'ai-send' as const,
      operationId: 'direct',
      requestHash: chatRequestHash({}),
      dataTimelineId: CHAT_TIMELINE,
      result: { nested: { text: 'original' } },
    };
    const pending = r.transactions.run((tx) =>
      r.receipts.insertComplete(tx, id, evidence),
    );
    try {
      await waitForLock();
      evidence.result.nested.text = 'changed';
      evidence.operationId = 'changed';
    } finally {
      release.open();
    }
    await holder;
    expect((await pending).result).toEqual({ nested: { text: 'original' } });
    expect(await receipt(r, id, 'changed')).toBeNull();
    await expect(
      r.transactions.run((tx) =>
        r.receipts.findReceipt(
          tx,
          id,
          'community-create' as ChatOperationType,
          'x',
        ),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('malicious strings, Unicode length, backslashes, NUL and prototype-safe JSON round trip', async () => {
    const r = repositories(),
      id = await owner(),
      message = "'; SELECT pg_sleep(10); -- \\ \0 " + '😀'.repeat(400);
    const saved = await send(r, id, 'codec', { ...input, message });
    expect(saved).toMatchObject({
      userMessage: { message },
      assistantMessage: { message: 'en: ' + message },
    });
    expect((await history(r, id))[0].message).toBe(message);
    await expect(
      send(r, id, 'too-long', { ...input, message: '😀'.repeat(501) }),
    ).rejects.toMatchObject({ category: 'CHECK' });
    const result = JSON.parse(
      '{"__proto__":{"polluted":true},"back\\\\slash":"nul\\u0000"}',
    ) as unknown;
    await r.transactions.run((tx) =>
      r.receipts.insertComplete(tx, id, {
        operationType: 'ai-send',
        operationId: 'json',
        requestHash: chatRequestHash({}),
        dataTimelineId: CHAT_TIMELINE,
        result,
      }),
    );
    expect((await receipt(r, id, 'json'))?.result).toEqual(result);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  });
  it.each([
    'UPDATE lc_app.mutation_receipts SET request_hash=request_hash',
    'DELETE FROM lc_app.mutation_receipts',
    'TRUNCATE lc_app.mutation_receipts',
  ])('runtime cannot mutate immutable receipt evidence: %s', async (sql) => {
    const r = repositories();
    await expect(
      r.transactions.run((tx) => r.transactions.query(tx, sql)),
    ).rejects.toMatchObject(
      sql.startsWith('TRUNCATE')
        ? { category: 'TRANSACTION_USAGE' }
        : { category: 'PERMISSION', sqlState: '42501' },
    );
    if (sql.startsWith('TRUNCATE'))
      await expect(
        r.db.withClient((client) => client.query(sql)),
      ).rejects.toMatchObject({ category: 'PERMISSION', sqlState: '42501' });
  });
  it('runtime FKs, roles, required columns and unique owner/language barriers remain enforced', async () => {
    const r = repositories(),
      id = await owner();
    await expect(
      r.transactions.run((tx) =>
        r.receipts.insertComplete(tx, nextChatId(), {
          operationType: 'ai-send',
          operationId: 'orphan',
          requestHash: chatRequestHash({}),
          dataTimelineId: CHAT_TIMELINE,
          result: { ok: true },
        }),
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY', sqlState: '23503' });
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.chat_messages(id,user_id,target_language,role,message) VALUES($1,$2,$3,$4,$5)',
          [nextChatId(), id, 'en', 'system', 'invalid'],
        ),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    await send(r, id, 'seed');
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.chat_barriers(id,user_id,target_language) VALUES($1,$2,$3)',
          [nextChatId(), id, 'en'],
        ),
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE', sqlState: '23505' });
    await expect(
      r.transactions.run((tx) =>
        r.receipts.insertComplete(tx, id, {
          operationType: 'ai-send',
          operationId: 'seed',
          requestHash: chatRequestHash({}),
          dataTimelineId: CHAT_TIMELINE,
          result: { ok: true },
        }),
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE' });
  });
  it('provenance is checked before hash; absent/null/mismatch and incomplete receipts never become no-op success', async () => {
    const r = repositories(),
      id = await owner(),
      hash = chatRequestHash({
        message: 'hello',
        language: 'en',
        targetLanguage: 'en',
      });
    for (const kind of ['missing', 'null', 'other', 'incomplete'] as const) {
      const raw: Raw = {
        _id: nextChatId(),
        userId: id,
        operationType: 'ai-send',
        operationId: kind,
        requestHash:
          kind === 'other' ? chatRequestHash({ changed: true }) : hash,
        result: { frozen: true },
      };
      if (kind === 'null') raw.dataTimelineId = null;
      if (kind === 'other')
        raw.dataTimelineId = '22222222-2222-4222-8222-222222222222';
      if (kind === 'incomplete') {
        raw.dataTimelineId = CHAT_TIMELINE;
        delete raw.result;
      }
      await admit('receipts', raw);
      await expect(send(r, id, kind)).rejects.toMatchObject(
        kind === 'missing'
          ? { code: 'RECEIPT_TIMELINE_UNVERIFIED' }
          : kind === 'incomplete'
            ? { category: 'CHECK' }
            : { code: 'SERVER_TIMELINE_CHANGED' },
      );
      if (kind === 'missing')
        expect(
          await r.transactions.run((tx) =>
            r.chat.send(tx, id, input, {
              ...options(kind),
              legacyReceipts: true,
            }),
          ),
        ).toEqual({ frozen: true });
    }
    expect(r.calls()).toBe(0);
    expect(await barrier(r, id)).toBeNull();
  });
  it('requires correct live transaction, rejects read-only writes and cannot construct an active provider', async () => {
    const r = repositories(),
      other = repositories(),
      id = await owner();
    let completed!: FoundationTx;
    await expect(
      other.transactions.run((tx) => r.chat.getHistory(tx, id)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    await r.transactions.run((tx) => {
      completed = tx;
      return Promise.resolve();
    });
    await expect(r.chat.getHistory(completed, id)).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
    await expect(
      r.transactions.run(
        (tx) => r.chat.send(tx, id, input, options('readonly')),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    expect(() =>
      createDisposableChat(r.db, undefined, { generateReply: syntheticReply }),
    ).toThrow('APPLICATION_PG_DISABLED');
    const disabled = new ApplicationDatabase(applicationPgConfig({}));
    try {
      expect(() =>
        createDisposableChat(disabled, 'synthetic-chat-tests', {
          generateReply: syntheticReply,
        }),
      ).toThrow('APPLICATION_PG_DISABLED');
    } finally {
      await disabled.close();
    }
  });
  it('swallowed SQL error cannot commit a complete pair or its receipt', async () => {
    const r = repositories(),
      id = await owner();
    await expect(
      r.transactions.run(async (tx) => {
        await r.chat.send(tx, id, input, options('swallowed'));
        try {
          await r.transactions.query(tx, 'SELECT 1/0');
        } catch {
          /* manager must reject COMMIT */
        }
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect(await history(r, id)).toEqual([]);
    expect(await barrier(r, id)).toBeNull();
    expect(await receipt(r, id, 'swallowed')).toBeNull();
  });
  it('lock timeout leaves no effect or receipt and a later same-key attempt succeeds', async () => {
    const holder = repositories(),
      r = repositories({ APPLICATION_PG_LOCK_MS: '50' }),
      id = await owner(),
      held = gate(),
      release = gate();
    const first = holder.transactions.run(async (tx) => {
      await holder.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await held.promise;
    try {
      await expect(send(r, id, 'timeout')).rejects.toMatchObject({
        category: 'TIMEOUT',
      });
      expect(r.calls()).toBe(0);
    } finally {
      release.open();
    }
    await first;
    expect(await receipt(r, id, 'timeout')).toBeNull();
    await send(r, id, 'timeout');
    expect(await history(r, id)).toHaveLength(2);
    expect(r.db.metrics()).toMatchObject({ waiting: 0, leased: 0 });
  });
  it('provider fault is sanitized and rolls back barrier without fabricated successful history', async () => {
    const r = repositories({}, () =>
        Promise.reject(Error('Synthetic private provider detail')),
      ),
      id = await owner();
    const error: unknown = await send(r, id, 'provider').catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ category: 'DATABASE' });
    expect(JSON.stringify(error)).not.toContain('private provider detail');
    expect(await history(r, id)).toEqual([]);
    expect(await barrier(r, id)).toBeNull();
    expect(await receipt(r, id, 'provider')).toBeNull();
  });
  it('transaction deadline invalidates a delayed effect handle and pool remains usable', async () => {
    const entered = gate(),
      release = gate(),
      r = repositories(
        { APPLICATION_PG_TRANSACTION_MS: '120' },
        async (...args) => {
          entered.open();
          await release.promise;
          return syntheticReply(...args);
        },
      ),
      id = await owner();
    // Separate cold connection/schema setup from the unchanged 120 ms delayed
    // effect deadline; fail promptly if that effect was never reached.
    expect(await r.db.health()).toBe(true);
    const pending = send(r, id, 'deadline');
    const checked = expect(pending).rejects.toMatchObject({
      category: 'TIMEOUT',
    });
    try {
      await Promise.race([
        entered.promise,
        pending.then(
          () => {
            throw Error('DELAYED_EFFECT_NOT_HELD');
          },
          () => {
            throw Error('DEADLINE_SETUP_DID_NOT_REACH_EFFECT');
          },
        ),
      ]);
      await checked;
    } finally {
      release.open();
    }
    await delay(40);
    expect(await history(r, id)).toEqual([]);
    expect(await receipt(r, id, 'deadline')).toBeNull();
    expect(await barrier(r, id)).toBeNull();
    expect(r.db.metrics()).toMatchObject({ waiting: 0, leased: 0 });
  });
  it.each([
    null,
    { reply: ' ', correction: '' },
    { reply: 'reply' },
    { reply: 'reply', correction: 1 },
    { reply: 'reply', correction: '', extra: NaN },
  ])(
    'review: rejects malformed synthetic reply %j with full barrier rollback',
    async (generated) => {
      const r = repositories({}, () => Promise.resolve(generated)),
        id = await owner();
      await expect(send(r, id, 'malformed')).rejects.toMatchObject({
        category: 'CHECK',
      });
      expect(await history(r, id)).toEqual([]);
      expect(await barrier(r, id)).toBeNull();
      expect(await receipt(r, id, 'malformed')).toBeNull();
    },
  );
  it('review: captures factory functions and copies reply/returned receipt objects', async () => {
    const db = new ApplicationDatabase(config());
    pools.push(db);
    const id = await owner();
    const generated = {
      reply: 'original reply',
      correction: 'original correction',
    };
    const effects: SyntheticChatEffects = {
      now: () => new Date(CHAT_NOW),
      generateReply: () => Promise.resolve(generated),
    };
    const r = createDisposableChat(db, 'synthetic-chat-tests', effects);
    effects.generateReply = () =>
      Promise.reject(Error('Replacement must not run'));
    effects.now = () => new Date(NaN);
    const result = await r.transactions.run((tx) =>
      r.chat.send(tx, id, input, options('copy')),
    );
    generated.reply = 'mutated';
    expect(result).toMatchObject({
      reply: 'original reply',
      userMessage: { createdAt: CHAT_NOW.toISOString() },
    });
    const frozen = await r.transactions.run((tx) =>
      r.receipts.findReceipt(tx, id, 'ai-send', 'copy'),
    );
    (frozen!.result as { reply: string }).reply = 'mutated read';
    expect(
      await r.transactions.run((tx) =>
        r.chat.send(tx, id, input, options('copy')),
      ),
    ).toMatchObject({ reply: 'original reply' });
  });
  it('review: unverified language hints do not alter query/clear membership and null XP does not block chat', async () => {
    const r = repositories(),
      id = await owner();
    await admin.query(
      'UPDATE lc_app.users SET total_xp=NULL,legacy_meta=$1 WHERE id=$2',
      [
        JSON.stringify({
          v: 1,
          absent: [],
          null: ['totalXp'],
          bsonTypes: {},
          defaultProjection: [],
        }),
        id,
      ],
    );
    await send(r, id, 'seed');
    await admin.query(
      'UPDATE lc_app.chat_messages SET language_key=$1 WHERE user_id=$2',
      ['de', id],
    );
    expect(await history(r, id, 'en')).toHaveLength(2);
    expect(await history(r, id, 'de')).toEqual([]);
    expect(await clear(r, id, 'wrong-language', 'de')).toEqual({
      success: true,
      deletedCount: 0,
    });
    expect(await clear(r, id, 'right-language', 'en')).toEqual({
      success: true,
      deletedCount: 2,
    });
  });
  it('review: unsupported JSON and ill-formed Unicode fail explicitly without durable success', async () => {
    const r = repositories(),
      id = await owner();
    const cyclic: Raw = {};
    cyclic.self = cyclic;
    for (const result of [
      undefined,
      new Date(),
      cyclic,
      { value: Infinity },
      { value: BigInt(1) },
      Array(1),
    ])
      await expect(
        r.transactions.run((tx) =>
          r.receipts.insertComplete(tx, id, {
            operationType: 'ai-send',
            operationId: 'invalid-json',
            requestHash: chatRequestHash({}),
            dataTimelineId: CHAT_TIMELINE,
            result,
          }),
        ),
      ).rejects.toMatchObject({ category: 'CHECK' });
    await expect(
      send(r, id, 'invalid-unicode', { ...input, message: '\ud800' }),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(await receipt(r, id, 'invalid-json')).toBeNull();
    expect(await receipt(r, id, 'invalid-unicode')).toBeNull();
    expect(await barrier(r, id)).toBeNull();
  });
  it('review: ill-formed Unicode is rejected before any synthetic provider effect', async () => {
    const r = repositories(),
      id = await owner();
    await expect(
      send(r, id, 'unicode-before-effect', { ...input, message: '\ud800' }),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(r.calls()).toBe(0);
    expect(await barrier(r, id)).toBeNull();
    expect(await receipt(r, id, 'unicode-before-effect')).toBeNull();
  });
});
