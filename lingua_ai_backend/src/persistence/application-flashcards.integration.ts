import { Client } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import { ApplicationPgError } from './pg-errors';
import {
  createDisposableFlashcards,
  type FlashcardMutation,
} from './flashcards.repositories';
import {
  PgFlashcardOperationsRepository,
  flashcardRequestHash,
} from './flashcard-operations.repository';
import { flashcardFields, newFlashcardId } from './flashcard-mapping';
import { mapDomainRow } from './domain-row-mapping';
import { encodePayloadText, mapPayloadJson } from './pg-row-mapping';
import type { FoundationTx } from './application-transaction';
import {
  CARD_NOW,
  CARD_OWNER,
  CARD_OTHER,
  CARD_SEED,
  CARD_OTHER_SEED,
  CARD_TIMELINE,
  syntheticContext,
  flashcardContract,
  normalizeFlashcardContract,
  publicCard,
  unicodeCardInput,
} from './flashcards-contract.test-support';

type Raw = Record<string, unknown>;
const corpus = JSON.parse(
  readFileSync('/workspace/b3-mongo-parity.json', 'utf8'),
) as {
  source: string;
  contract: unknown;
  contextCalls: number;
  createHash: string;
  legacyRows: Raw[];
  legacyAll: Raw[];
  legacyDue: Raw[];
  noop: unknown[];
  legacyCreateRejected: boolean;
  unicode: unknown;
  r1Saves: { raw: Raw; input: { note?: string }; expected: unknown }[];
};
const identity = {
  environment: 'synthetic-m3a',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
};
const timeline = { dataTimelineId: CARD_TIMELINE };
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
  clock = () => new Date(CARD_NOW),
  generate = syntheticContext,
) {
  const db = new ApplicationDatabase(config(extra));
  pools.push(db);
  let calls = 0;
  return {
    db,
    contextCalls: () => calls,
    ...createDisposableFlashcards(db, 'synthetic-flashcards-tests', {
      now: clock,
      generateContext: (word, translation, language) => {
        calls++;
        return generate(word, translation, language);
      },
    }),
  };
}
async function owner(id = newFlashcardId()) {
  await admin.query(
    'INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,$2,$3,$4)',
    [
      id,
      'Synthetic card owner',
      id + '@example.invalid',
      randomBytes(32).toString('hex'),
    ],
  );
  return id;
}
// Fixture-only admission, fixed reviewed field map, no real backup/import surface.
async function admit(raw: Raw) {
  const values: unknown[] = flashcardFields.map(([field, , kind]) => {
    const value = raw[field];
    if (value === undefined || value === null) return null;
    if (kind === 'text') return encodePayloadText(value as string);
    if (kind === 'date') return new Date(value as string | number);
    if (kind === 'json') return JSON.stringify(mapPayloadJson(value));
    return value;
  });
  const meta = {
    v: 1,
    absent: flashcardFields
      .filter(([field]) => !Object.hasOwn(raw, field))
      .map(([field]) => field),
    null: flashcardFields
      .filter(([field]) => raw[field] === null)
      .map(([field]) => field),
    bsonTypes: {},
    defaultProjection: [],
  };
  values.push(JSON.stringify(meta));
  await admin.query(
    `INSERT INTO lc_app.flashcards(${flashcardFields.map(([, column]) => column).join(',')},legacy_meta)
    VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')})`,
    values,
  );
}
async function seed(userId: string, id = newFlashcardId(), patch: Raw = {}) {
  await admit({
    _id: id,
    userId,
    targetWord: 'seed',
    turkishTranslation: 'translation',
    targetLanguage: 'English',
    interval: 0,
    easinessFactor: 2.5,
    nextReviewDate: CARD_NOW.toISOString(),
    reviewCount: 0,
    history: [],
    aiContext: { sentences: ['old'], mnemonic: 'old' },
    __v: 0,
    createdAt: CARD_NOW.toISOString(),
    updatedAt: CARD_NOW.toISOString(),
    ...patch,
  });
  return id;
}
const mutate = (
  r: ReturnType<typeof repositories>,
  ownerId: string,
  c: FlashcardMutation,
  key?: string,
) =>
  r.transactions.run((tx) =>
    r.flashcards.mutate(tx, ownerId, c, { ...timeline, operationId: key }),
  );
const review = (
  r: ReturnType<typeof repositories>,
  id: string,
  ownerId: string,
  key?: string,
  score = 4,
) => mutate(r, ownerId, { type: 'review-flashcard', id, score }, key);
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

beforeAll(async () => {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    corpus.source !== 'synthetic-mongo-flashcards-v1'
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
    name = 'lc_app_test_' + randomUUID().replaceAll('-', '');
    if (!/^lc_app_test_[0-9a-f]{32}$/.test(name))
      throw Error('Unsafe fixture name');
    await root.query(`CREATE DATABASE ${name} OWNER lc_app_owner`);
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
      reference: 'synthetic-b3-contracts',
      emptyTargetApproved: true,
      closedAndIsolated: true,
    },
  );
  await owner(CARD_OWNER);
  await owner(CARD_OTHER);
  await seed(CARD_OWNER, CARD_SEED);
  await seed(CARD_OTHER, CARD_OTHER_SEED);
  console.log(
    'REAL B3 POSTGRESQL 17.9, timezone',
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    'database',
    name,
  );
}, 60000);
afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(pools.splice(0).map((db) => db.close()));
});
afterAll(async () => {
  await admin?.end();
});

describe('inactive flashcard repositories on real PostgreSQL', () => {
  jest.setTimeout(60000);
  it('matches actual Mongo CRUD, current-resource replay, SRS versions, errors and tombstones', async () => {
    const r = repositories();
    const result = await flashcardContract({
      mutate: async (owner, c, key) =>
        publicCard(await mutate(r, owner, c, key)),
      all: (id, language) =>
        r.transactions.run((tx) => r.flashcards.getAll(tx, id, language), {
          readOnly: true,
        }),
      due: (id, language) =>
        r.transactions.run((tx) => r.flashcards.getDue(tx, id, language), {
          readOnly: true,
        }),
    });
    expect(normalizeFlashcardContract(result)).toEqual(corpus.contract);
    expect(r.contextCalls()).toBe(corpus.contextCalls);
    await r.transactions.run(async (tx) =>
      expect(
        (
          await r.operations.findReceipt(
            tx,
            CARD_OWNER,
            'create-flashcard',
            'create1',
          )
        )?.requestHash,
      ).toBe(corpus.createHash),
    );
  });
  it('matches source no-op save timestamps after the clock advances', async () => {
    let now = new Date(CARD_NOW);
    const r = repositories({}, () => now);
    const command = {
      type: 'update-flashcard',
      id: CARD_OTHER_SEED,
      input: {},
    } as const;
    const first = publicCard(
      await mutate(r, CARD_OTHER, command, 'noop.first'),
    );
    now = new Date(CARD_NOW.getTime() + 1000);
    const second = publicCard(
      await mutate(r, CARD_OTHER, command, 'noop.second'),
    );
    expect(JSON.parse(JSON.stringify([first, second])) as unknown).toEqual(
      corpus.noop,
    );
  });
  it('matches source hydrated legacy missing/null and due-date membership', async () => {
    for (const row of corpus.legacyRows) await admit(row);
    const fallback = corpus.legacyAll.find(
      (row) => row.targetWord === 'missing defaults',
    )!.nextReviewDate as string;
    const r = repositories({}, () => new Date(fallback));
    const all = await r.transactions.run(
      (tx) => r.flashcards.getAll(tx, CARD_OTHER, 'en'),
      { readOnly: true },
    );
    const due = await r.transactions.run(
      (tx) => r.flashcards.getDue(tx, CARD_OTHER, 'en'),
      { readOnly: true },
    );
    const sort = (value: unknown) => JSON.parse(JSON.stringify(value)) as Raw[];
    expect(
      sort(all).sort((a, b) =>
        (a.targetWord as string).localeCompare(b.targetWord as string),
      ),
    ).toEqual(
      [...corpus.legacyAll].sort((a, b) =>
        (a.targetWord as string).localeCompare(b.targetWord as string),
      ),
    );
    expect(sort(due)).toEqual(corpus.legacyDue);
    const unfiltered = await r.transactions.run(
      (tx) => r.flashcards.getAll(tx, CARD_OTHER),
      { readOnly: true },
    );
    expect(
      unfiltered.find((card) => card.targetWord === 'explicit null'),
    ).toMatchObject({
      interval: null,
      history: null,
      note: null,
      aiContext: ['legacy', 'loose'],
      __v: null,
    });
  });
  it('rejects the same required-language legacy save as Mongo without a receipt', async () => {
    const r = repositories({}, () => new Date(CARD_NOW.getTime() + 1000));
    expect(corpus.legacyCreateRejected).toBe(true);
    await expect(
      mutate(
        r,
        CARD_OTHER,
        {
          type: 'create-flashcard',
          input: {
            targetWord: 'missing defaults',
            turkishTranslation: 'new translation',
            targetLanguage: 'en',
          },
        },
        'legacy.create',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(
          tx,
          CARD_OTHER,
          'create-flashcard',
          'legacy.create',
        ),
      ),
    ).toBeNull();
  });
  it('preserves actual DTO Unicode length limits instead of counting UTF-16 units', async () => {
    const r = repositories({}, () => new Date(CARD_NOW.getTime() + 1000));
    const value = publicCard(
      await mutate(
        r,
        CARD_OWNER,
        { type: 'create-flashcard', input: unicodeCardInput },
        'unicode',
      ),
    );
    expect(normalizeFlashcardContract(value)).toEqual(corpus.unicode);
    await expect(
      mutate(
        r,
        CARD_OWNER,
        {
          type: 'create-flashcard',
          input: {
            ...unicodeCardInput,
            targetWord: unicodeCardInput.targetWord + 'x',
          },
        },
        'too-long',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('six concurrent same-key creates persist one card/receipt and invoke context once', async () => {
    const r = repositories(),
      id = await owner();
    const command = {
      type: 'create-flashcard',
      input: {
        targetWord: 'word',
        turkishTranslation: 'translation',
        targetLanguage: 'en',
      },
    } as const;
    const results = await Promise.all(
      Array.from({ length: 6 }, () => mutate(r, id, command, 'same')),
    );
    expect(new Set(results.map((x) => ('_id' in x ? x._id : null))).size).toBe(
      1,
    );
    expect(r.contextCalls()).toBe(1);
    expect(
      await r.transactions.run((tx) => r.flashcards.getAll(tx, id)),
    ).toHaveLength(1);
  });
  it('distinct create keys for the same raw word update one resource legitimately', async () => {
    const r = repositories(),
      id = await owner();
    const results = await Promise.all(
      ['a', 'b'].map((note) =>
        mutate(
          r,
          id,
          {
            type: 'create-flashcard',
            input: {
              targetWord: 'word',
              turkishTranslation: 'translation',
              targetLanguage: 'en',
              note,
            },
          },
          note,
        ),
      ),
    );
    expect(new Set(results.map((x) => ('_id' in x ? x._id : null))).size).toBe(
      1,
    );
    expect(r.contextCalls()).toBe(2);
  });
  it('same-key reviews append/version once, distinct keys serialize current SRS state', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    await Promise.all(
      Array.from({ length: 6 }, () => review(r, card, id, 'same')),
    );
    let rows = await r.transactions.run((tx) => r.flashcards.getAll(tx, id));
    expect(rows[0]).toMatchObject({ reviewCount: 1, __v: 1, interval: 1 });
    await Promise.all(
      ['one', 'two', 'three'].map((key) => review(r, card, id, key)),
    );
    rows = await r.transactions.run((tx) => r.flashcards.getAll(tx, id));
    expect(rows[0]).toMatchObject({ reviewCount: 4, __v: 4 });
    expect(rows[0].history).toHaveLength(4);
  });
  it('concurrent scalar patches retain both updates without incrementing array version', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    await Promise.all([
      mutate(
        r,
        id,
        { type: 'update-flashcard', id: card, input: { note: 'note' } },
        'note',
      ),
      mutate(
        r,
        id,
        {
          type: 'update-flashcard',
          id: card,
          input: { nativeLanguage: 'German' },
        },
        'native',
      ),
    ]);
    expect(
      (await r.transactions.run((tx) => r.flashcards.getAll(tx, id)))[0],
    ).toMatchObject({ note: 'note', nativeLanguage: 'German', __v: 0 });
  });
  it.each([true, false])(
    'review/delete serializes in both acquisition orders (review first=%s)',
    async (reviewFirst) => {
      const r = repositories(),
        id = await owner(),
        card = await seed(id);
      const held = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        await r.flashcards.mutate(
          tx,
          id,
          reviewFirst
            ? { type: 'review-flashcard', id: card, score: 4 }
            : { type: 'delete-flashcard', id: card },
          { ...timeline, operationId: reviewFirst ? 'review' : 'delete' },
        );
        held.open();
        await release.promise;
      });
      await Promise.race([held.promise, first]);
      const second = (
        reviewFirst
          ? mutate(r, id, { type: 'delete-flashcard', id: card }, 'delete')
          : review(r, card, id, 'review')
      ).catch((error: unknown) => error);
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await first;
      if (reviewFirst) {
        expect(await second).toMatchObject({
          message: 'Flashcard deleted successfully',
        });
        expect(await review(r, card, id, 'review')).toEqual({ _id: card });
      } else
        expect(await second).toMatchObject({
          code: 'FLASHCARD_NOT_FOUND',
          status: 404,
        });
      expect(
        await r.transactions.run((tx) => r.flashcards.getAll(tx, id)),
      ).toEqual([]);
    },
  );
  it('rolls back card and complete receipt on callback abort, including delete', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    for (const command of [
      { type: 'review-flashcard', id: card, score: 4 },
      { type: 'update-flashcard', id: card, input: { note: 'abort' } },
      { type: 'delete-flashcard', id: card },
    ] as FlashcardMutation[]) {
      await expect(
        r.transactions.run(async (tx) => {
          await r.flashcards.mutate(tx, id, command, {
            ...timeline,
            operationId: command.type,
          });
          throw new ApplicationPgError('ABORTED');
        }),
      ).rejects.toMatchObject({ category: 'ABORTED' });
      await r.transactions.run(async (tx) =>
        expect(
          await r.operations.findReceipt(tx, id, command.type, command.type),
        ).toBeNull(),
      );
    }
    expect(
      (await r.transactions.run((tx) => r.flashcards.getAll(tx, id)))[0],
    ).toMatchObject({ reviewCount: 0, __v: 0 });
  });
  it('failed complete-receipt SQL rolls back an already-mutated card', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    jest
      .spyOn(PgFlashcardOperationsRepository.prototype, 'insertComplete')
      .mockImplementationOnce(async (tx) => {
        await r.transactions.query(tx, 'SELECT 1/0');
        throw Error('Unreachable');
      });
    await expect(review(r, card, id, 'fail')).rejects.toMatchObject({
      category: 'DATABASE',
      sqlState: '22012',
    });
    expect(
      (await r.transactions.run((tx) => r.flashcards.getAll(tx, id)))[0],
    ).toMatchObject({ reviewCount: 0, __v: 0 });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(tx, id, 'review-flashcard', 'fail'),
      ),
    ).toBeNull();
    expect(await review(r, card, id, 'fail')).toMatchObject({ reviewCount: 1 });
  });
  it('lock timeout cleans up, does not call effects, and a later attempt succeeds', async () => {
    const blocker = repositories(),
      r = repositories({ APPLICATION_PG_LOCK_MS: '50' }),
      id = await owner(),
      card = await seed(id);
    const held = gate(),
      release = gate();
    const first = blocker.transactions.run(async (tx) => {
      await blocker.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await Promise.race([held.promise, first]);
    try {
      await expect(
        mutate(
          r,
          id,
          { type: 'update-flashcard', id: card, input: { note: 'wait' } },
          'wait',
        ),
      ).rejects.toMatchObject({ category: 'TIMEOUT', sqlState: '55P03' });
    } finally {
      release.open();
      await first;
    }
    expect(r.contextCalls()).toBe(0);
    await review(r, card, id, 'recovered');
    expect(r.db.metrics()).toMatchObject({ waiting: 0, leased: 0 });
  });
  it('captures mutable command, nested payload and timeline policy before lock waits', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    const held = gate(),
      release = gate();
    const first = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [id],
      );
      held.open();
      await release.promise;
    });
    await Promise.race([held.promise, first]);
    const input = { note: 'original' };
    const command = { type: 'update-flashcard', id: card, input } as const;
    const admission = {
      ...timeline,
      operationId: 'original',
      legacyReceipts: false,
    };
    const second = r.transactions
      .run((tx) => r.flashcards.mutate(tx, id, command, admission))
      .catch((error: unknown) => error);
    try {
      await waitForLock();
      input.note = 'changed';
      admission.operationId = 'changed';
      admission.dataTimelineId = '22222222-2222-4222-8222-222222222222';
    } finally {
      release.open();
    }
    await first;
    expect(await second).toMatchObject({ note: 'original' });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(tx, id, 'update-flashcard', 'original'),
      ),
    ).toMatchObject({ dataTimelineId: CARD_TIMELINE });
  });
  it('preserves same-language raw alias and missing-language keys on scalar saves', async () => {
    const r = repositories(),
      id = await owner(),
      alias = await seed(id);
    await mutate(
      r,
      id,
      { type: 'update-flashcard', id: alias, input: { targetLanguage: 'en' } },
      'same',
    );
    expect(
      (
        await admin.query<{ target_language: string; language_key: string }>(
          'SELECT target_language,language_key FROM lc_app.flashcards WHERE id=$1',
          [alias],
        )
      ).rows[0].target_language,
    ).toBe('English');
    await mutate(
      r,
      id,
      { type: 'update-flashcard', id: alias, input: { targetLanguage: 'de' } },
      'different',
    );
    expect(
      (
        await admin.query<{ target_language: string; language_key: string }>(
          'SELECT target_language,language_key FROM lc_app.flashcards WHERE id=$1',
          [alias],
        )
      ).rows[0],
    ).toEqual({ target_language: 'de', language_key: 'de' });
    const missing = newFlashcardId();
    await admit({
      _id: missing,
      userId: id,
      targetWord: 'legacy',
      turkishTranslation: 'translation',
    });
    await expect(
      mutate(
        r,
        id,
        {
          type: 'create-flashcard',
          input: {
            targetWord: 'legacy',
            turkishTranslation: 'new',
            targetLanguage: 'en',
          },
        },
        'legacy',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(tx, id, 'create-flashcard', 'legacy'),
      ),
    ).toBeNull();
  });
  it('keeps omission and explicit null distinct and rejects null update DTO fields', async () => {
    const r = repositories(),
      id = await owner();
    const c = await mutate(
      r,
      id,
      {
        type: 'create-flashcard',
        input: {
          targetWord: 'nullable',
          turkishTranslation: 'translation',
          targetLanguage: 'en',
          note: null,
          exampleSentence: null,
        },
      },
      'null',
    );
    expect(c).toMatchObject({
      note: null,
      exampleSentence: null,
      nativeLanguage: 'Turkish',
    });
    await expect(
      mutate(
        r,
        id,
        {
          type: 'update-flashcard',
          id: (c as { _id: string })._id,
          input: { note: null } as never,
        },
        'reject',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('scopes owner/card operations and refuses replay pointing to a changed owner', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner(),
      card = await seed(b);
    for (const c of [
      { type: 'update-flashcard', id: card, input: {} },
      { type: 'review-flashcard', id: card, score: 4 },
      { type: 'delete-flashcard', id: card },
    ] as FlashcardMutation[])
      await expect(mutate(r, a, c, 'foreign')).rejects.toMatchObject({
        status: 403,
      });
    await r.transactions.run((tx) =>
      r.operations.insertComplete(tx, a, {
        operationType: 'review-flashcard',
        operationId: 'corrupt-ref',
        requestHash: flashcardRequestHash({ id: card, score: 4 }),
        resourceId: card,
        dataTimelineId: CARD_TIMELINE,
      }),
    );
    await expect(review(r, card, a, 'corrupt-ref')).rejects.toMatchObject({
      code: 'FLASHCARD_OWNER_CHANGED',
      status: 403,
    });
    expect(
      (await r.transactions.run((tx) => r.flashcards.getAll(tx, b)))[0],
    ).toMatchObject({ reviewCount: 0 });
  });
  it('operation uniqueness, immutable evidence and resource tombstones use actual runtime permissions', async () => {
    const r = repositories(),
      id = await owner(),
      resource = newFlashcardId(),
      input = {
        operationType: 'review-flashcard',
        operationId: 'once',
        requestHash: flashcardRequestHash({ id: resource, score: 4 }),
        resourceId: resource,
        dataTimelineId: CARD_TIMELINE,
      } as const;
    await r.transactions.run((tx) =>
      r.operations.insertComplete(tx, id, input),
    ); // intentionally no card FK
    expect(await review(r, resource, id, 'once')).toEqual({ _id: resource });
    await expect(
      r.transactions.run((tx) => r.operations.insertComplete(tx, id, input)),
    ).rejects.toMatchObject({ category: 'UNIQUE', sqlState: '23505' });
    await expect(
      r.transactions.run((tx) =>
        r.operations.insertComplete(tx, 'eeeeeeeeeeeeeeeeeeeeeeee', input),
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY' });
    for (const sql of [
      'UPDATE lc_app.flashcard_operations SET request_hash=request_hash',
      'DELETE FROM lc_app.flashcard_operations',
    ])
      await expect(
        r.transactions.run((tx) => r.transactions.query(tx, sql)),
      ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.flashcards(id,user_id,target_word,turkish_translation) VALUES($1,$2,$3,$4)',
          [newFlashcardId(), 'eeeeeeeeeeeeeeeeeeeeeeee', 'word', 'translation'],
        ),
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY' });
  });
  it('raw owner/language/word uniqueness rolls back a conflicting rename', async () => {
    const r = repositories(),
      id = await owner(),
      first = await seed(id),
      second = await seed(id, newFlashcardId(), { targetWord: 'second' });
    await expect(
      mutate(
        r,
        id,
        { type: 'update-flashcard', id: second, input: { targetWord: 'seed' } },
        'conflict',
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE' });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(tx, id, 'update-flashcard', 'conflict'),
      ),
    ).toBeNull();
    expect(
      await r.transactions.run((tx) => r.flashcards.getAll(tx, id)),
    ).toHaveLength(2);
    expect(first).not.toBe(second);
  });
  it.each([0, 1, 2, 3, 4, 5])(
    'persists supported score %s and complete review evidence',
    async (score) => {
      const r = repositories(),
        id = await owner(),
        card = await seed(id);
      const value = await review(r, card, id, 'score', score);
      expect(value).toMatchObject({
        reviewCount: 1,
        __v: 1,
        interval: 1,
        history: [{ score, date: CARD_NOW }],
      });
    },
  );
  it('validates inputs, malicious values, accessors and closed operation enums before persistence', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    let invoked = false;
    await expect(
      mutate(
        r,
        id,
        {
          type: 'create-flashcard',
          input: {
            get targetWord() {
              invoked = true;
              return 'getter';
            },
            turkishTranslation: 't',
            targetLanguage: 'en',
          },
        },
        'getter',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(invoked).toBe(false);
    for (const score of [-1, 6, 1.5, NaN, Infinity])
      await expect(review(r, card, id, 'bad', score)).rejects.toMatchObject({
        category: 'CHECK',
      });
    await expect(review(r, "'; DROP TABLE x--", id)).rejects.toMatchObject({
      category: 'CHECK',
    });
    await expect(review(r, card, "' OR 1=1--")).rejects.toMatchObject({
      status: 404,
    });
    await expect(review(r, card, id, 'bad key')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      mutate(r, id, { type: 'unknown' } as never, 'bad'),
    ).rejects.toMatchObject({ category: 'CHECK' });
    const word = "quote' \\ \0 --";
    const made = await mutate(
      r,
      id,
      {
        type: 'create-flashcard',
        input: {
          targetWord: word,
          turkishTranslation: 'translation',
          targetLanguage: 'en',
        },
      },
      'parameter',
    );
    expect(made).toMatchObject({ targetWord: word });
  });
  it('preserves exact request hashes for aliases, null, omission and original resource spelling', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    await review(r, card.toUpperCase(), id, 'case');
    await expect(review(r, card, id, 'case')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(flashcardRequestHash({ note: null })).not.toBe(
      flashcardRequestHash({ note: undefined }),
    );
    expect(flashcardRequestHash({ targetLanguage: 'English' })).not.toBe(
      flashcardRequestHash({ targetLanguage: 'en' }),
    );
  });
  it('validates timeline provenance before replay hash and distinguishes missing/null', async () => {
    const r = repositories(),
      id = await owner(),
      card = await seed(id);
    await review(r, card, id, 'new');
    await expect(
      r.transactions.run((tx) =>
        r.flashcards.mutate(
          tx,
          id,
          { type: 'review-flashcard', id: card, score: 5 },
          {
            dataTimelineId: '22222222-2222-4222-8222-222222222222',
            operationId: 'new',
          },
        ),
      ),
    ).rejects.toMatchObject({ code: 'SERVER_TIMELINE_CHANGED' });
    for (const missing of [true, false]) {
      const key = missing ? 'missing' : 'null',
        meta = {
          v: 1,
          absent: missing ? ['dataTimelineId'] : [],
          null: missing ? [] : ['dataTimelineId'],
          bsonTypes: {},
          defaultProjection: [],
        };
      await admin.query(
        'INSERT INTO lc_app.flashcard_operations(id,user_id,operation_id,operation_type,request_hash,resource_id,data_timeline_id,legacy_meta) VALUES($1,$2,$3,$4,$5,$6,NULL,$7)',
        [
          newFlashcardId(),
          id,
          key,
          'review-flashcard',
          flashcardRequestHash({ id: card, score: 4 }),
          card,
          JSON.stringify(meta),
        ],
      );
      await expect(review(r, card, id, key)).rejects.toMatchObject({
        code: missing
          ? 'RECEIPT_TIMELINE_UNVERIFIED'
          : 'SERVER_TIMELINE_CHANGED',
      });
      const result = r.transactions.run((tx) =>
        r.flashcards.mutate(
          tx,
          id,
          { type: 'review-flashcard', id: card, score: 4 },
          { ...timeline, operationId: key, legacyReceipts: true },
        ),
      );
      if (missing)
        await expect(result).resolves.toMatchObject({ reviewCount: 1 });
      else
        await expect(result).rejects.toMatchObject({
          code: 'SERVER_TIMELINE_CHANGED',
        });
    }
  });
  it('requires explicit scope/live transaction and rejects read-only writes', async () => {
    const r = repositories(),
      other = repositories(),
      id = await owner(),
      card = await seed(id);
    let completed!: FoundationTx;
    await expect(
      other.transactions.run((tx) => r.flashcards.getAll(tx, id)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    await r.transactions.run((tx) => {
      completed = tx;
      return Promise.resolve();
    });
    await expect(r.flashcards.getAll(completed, id)).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
    await expect(
      r.transactions.run(
        (tx) =>
          r.flashcards.mutate(
            tx,
            id,
            { type: 'delete-flashcard', id: card },
            timeline,
          ),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    expect(() =>
      createDisposableFlashcards(r.db, undefined, {
        generateContext: syntheticContext,
      }),
    ).toThrow('APPLICATION_PG_DISABLED');
  });
  it('provider faults and swallowed SQL errors cannot commit partial state', async () => {
    const r = repositories(
        {},
        () => new Date(CARD_NOW),
        () => Promise.reject(new Error('Synthetic provider unavailable')),
      ),
      id = await owner();
    await expect(
      mutate(
        r,
        id,
        {
          type: 'create-flashcard',
          input: {
            targetWord: 'failed',
            turkishTranslation: 't',
            targetLanguage: 'en',
          },
        },
        'failed',
      ),
    ).rejects.toMatchObject({ category: 'DATABASE' });
    expect(
      await r.transactions.run((tx) =>
        r.operations.findReceipt(tx, id, 'create-flashcard', 'failed'),
      ),
    ).toBeNull();
    const normal = repositories(),
      card = await seed(id);
    await expect(
      normal.transactions.run(async (tx) => {
        await normal.flashcards.mutate(
          tx,
          id,
          { type: 'review-flashcard', id: card, score: 4 },
          { ...timeline, operationId: 'swallowed' },
        );
        try {
          await normal.transactions.query(tx, 'SELECT 1/0');
        } catch {
          /* manager must reject commit */
        }
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect(
      (
        await normal.transactions.run((tx) => normal.flashcards.getAll(tx, id))
      )[0],
    ).toMatchObject({ reviewCount: 0 });
  });
  it.each(
    corpus.r1Saves.map((fixture) => [fixture.raw.targetWord, fixture] as const),
  )(
    'R1 legacy scalar save matches actual Mongo response and stored presence: %s',
    async (_, fixture) => {
      let now = new Date(CARD_NOW);
      const r = repositories(
        {},
        () => new Date(now),
        (word, translation, language) => {
          if (
            word === 'r1 hydration date' ||
            word === 'r1 unchanged scalar defaults'
          )
            now = new Date(CARD_NOW.getTime() + 60000);
          return syntheticContext(word, translation, language);
        },
      );
      await admit(fixture.raw);
      const response = await mutate(
        r,
        CARD_OTHER,
        {
          type: 'update-flashcard',
          id: fixture.raw._id as string,
          input: fixture.input,
        },
        'r1.' + (fixture.raw._id as string),
      );
      const stored = mapDomainRow(
        (
          await admin.query('SELECT * FROM lc_app.flashcards WHERE id=$1', [
            fixture.raw._id,
          ])
        ).rows[0] as Raw,
        flashcardFields,
      );
      expect(response).toMatchObject({ _id: fixture.raw._id });
      expect(
        normalizeFlashcardContract({ response: publicCard(response), stored }),
      ).toEqual(fixture.expected);
    },
  );
});
