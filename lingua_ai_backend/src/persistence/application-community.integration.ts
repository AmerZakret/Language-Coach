import { Client } from 'pg';
import { FixtureDatabases } from './fixture-databases.test-support';
import { ApplicationPgError } from './pg-errors';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { migrateApplication } from './application-migrations';
import type { FoundationTx } from './application-transaction';
import {
  createDisposableCommunity,
  type CommunityMutation,
  type CommunityOperationType,
} from './community.repositories';
import { communityFields, type CommunityPostRecord } from './community-mapping';
import { encodePayloadText } from './pg-row-mapping';
import { nextChatId } from './chat-mapping';
import { SyntheticCommunityMedia } from './community-media';
import { createDisposableCommunityReferenceReader } from './community-references.repository';
import {
  mutationRequestHash,
  type MutationTestAdmission,
} from './mutation-receipts.repository';
import {
  COMMUNITY_NOW,
  COMMUNITY_OWNER,
  COMMUNITY_OTHER,
  COMMUNITY_THIRD,
  COMMUNITY_TIMELINE,
  imageFingerprint,
  communityContract,
  normalizeCommunity,
  publicCommunityResult,
} from './community-contract.test-support';

type Raw = Record<string, unknown>;
const corpus = JSON.parse(
  readFileSync('/workspace/b5-mongo-parity.json', 'utf8'),
) as {
  source: string;
  contract: Raw;
  membershipContract: unknown;
  createHash: string;
  legacy: { raw: Raw; response: unknown; stored: unknown }[];
  legacyReaction: unknown;
  feedRows: Raw[];
  feeds: unknown[];
  referenceRows: Raw[];
  referenceStates: boolean[];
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
function repositories(extra: NodeJS.ProcessEnv = {}) {
  const db = new ApplicationDatabase(config(extra));
  pools.push(db);
  let offset = 0;
  return {
    db,
    setTime: (ms: number) => {
      offset = ms;
    },
    ...createDisposableCommunity(db, 'synthetic-community-tests', {
      now: () => new Date(COMMUNITY_NOW.getTime() + offset),
    }),
  };
}
const options = (key: string): MutationTestAdmission => ({
  operationId: key,
  dataTimelineId: COMMUNITY_TIMELINE,
});
const mutate = (
  r: ReturnType<typeof repositories>,
  actor: string,
  c: CommunityMutation,
  key: string = randomUUID(),
) => r.transactions.run((tx) => r.community.mutate(tx, actor, c, options(key)));
const find = (r: ReturnType<typeof repositories>, id: string) =>
  r.transactions.run((tx) => r.community.findOne(tx, id), { readOnly: true });
const feed = (
  r: ReturnType<typeof repositories>,
  actor = COMMUNITY_OWNER,
  page = 1,
  limit = 10,
  language?: string,
) =>
  r.transactions.run(
    (tx) => r.community.feed(tx, actor, page, limit, language),
    { readOnly: true },
  );
const receipt = (
  r: ReturnType<typeof repositories>,
  actor: string,
  type: CommunityOperationType,
  key: string,
) =>
  r.transactions.run((tx) => r.receipts.findReceipt(tx, actor, type, key), {
    readOnly: true,
  });
const create = async (
  r: ReturnType<typeof repositories>,
  actor: string = COMMUNITY_OWNER,
  key: string = randomUUID(),
  text = 'post',
) =>
  (await mutate(
    r,
    actor,
    {
      type: 'community-create',
      authorName: 'Stored',
      learningLanguage: 'en',
      text,
    },
    key,
  )) as CommunityPostRecord;
const like = (
  r: ReturnType<typeof repositories>,
  actor: string,
  id: string,
  liked: boolean,
  key: string = randomUUID(),
) => mutate(r, actor, { type: 'community-reaction', id, liked }, key);
const edit = (
  r: ReturnType<typeof repositories>,
  actor: string,
  id: string,
  expectedRevision: number,
  text?: string | null,
  key: string = randomUUID(),
) =>
  mutate(
    r,
    actor,
    { type: 'community-update', id, expectedRevision, text },
    key,
  );
const remove = (
  r: ReturnType<typeof repositories>,
  actor: string,
  id: string,
  expectedRevision: number,
  key: string = randomUUID(),
) => mutate(r, actor, { type: 'community-delete', id, expectedRevision }, key);
async function owner(id = nextChatId(), userName = 'Fixture user') {
  await admin.query(
    'INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,$2,$3,$4)',
    [
      id,
      encodePayloadText(userName),
      id + '@example.invalid',
      randomBytes(32).toString('hex'),
    ],
  );
  return id;
}
// Synthetic admission only. Duplicate/inconsistent legacy arrays cannot be silently
// deduplicated or repaired to fit the reviewed normalized schema.
async function admit(raw: Raw) {
  const members = raw.likes ?? [];
  if (
    !Array.isArray(members) ||
    members.some(
      (id: unknown) => typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id),
    ) ||
    new Set(members).size !== members.length ||
    (typeof raw.likesCount === 'number' && raw.likesCount !== members.length)
  )
    throw Error('Unsupported fixture membership/count');
  const fields = communityFields.filter(
    ([f]) => f !== 'likes' && f !== 'likesCount',
  );
  const values: unknown[] = fields.map(([f, , kind]) => {
    const value = raw[f];
    if (value == null) return null;
    if (kind === 'text') return encodePayloadText(value as string);
    if (kind === 'date') return new Date(value as string);
    return value;
  });
  values.push(
    JSON.stringify({
      v: 1,
      absent: communityFields
        .filter(([f]) => !Object.hasOwn(raw, f))
        .map(([f]) => f),
      null: communityFields.filter(([f]) => raw[f] === null).map(([f]) => f),
      bsonTypes: {},
      defaultProjection: [],
    }),
  );
  await admin.query(
    `INSERT INTO lc_app.community_posts(${fields.map(([, c]) => c).join(',')},legacy_meta) VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')})`,
    values,
  );
  for (const [i, id] of members.entries())
    await admin.query(
      'INSERT INTO lc_app.community_likes(post_id,user_id,ordinal) VALUES($1,$2,$3)',
      [raw._id, id, i],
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
    corpus.source !== 'synthetic-mongo-community-v1'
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
      reference: 'synthetic-b5-community',
      emptyTargetApproved: true,
      closedAndIsolated: true,
    },
  );
  await owner(COMMUNITY_OWNER, 'User 0');
  await owner(COMMUNITY_OTHER, 'User 1');
  await owner(COMMUNITY_THIRD, 'User 2');
  console.log('REAL B5 POSTGRESQL 17.9, database', name);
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

describe('inactive Community repositories on real PostgreSQL', () => {
  jest.setTimeout(60000);
  it('M5: preserves a completed JSON-null result through storage and keyed replay', async () => {
    const r = repositories();
    const key = 'm5-json-null-result';
    const command = {
      type: 'community-delete' as const,
      id: 'ffffffffffffffffffffffff',
      expectedRevision: 0,
    };
    const inserted = await r.transactions.run((tx) =>
      r.receipts.insertComplete(tx, COMMUNITY_OWNER, {
        operationType: command.type,
        operationId: key,
        requestHash: mutationRequestHash({
          id: command.id,
          expectedRevision: command.expectedRevision,
        }),
        dataTimelineId: COMMUNITY_TIMELINE,
        result: null,
      }),
    );
    expect(inserted.result).toBeNull();
    expect(
      (await receipt(r, COMMUNITY_OWNER, command.type, key))?.result,
    ).toBeNull();
    // Replay returns the original frozen result before looking up the deleted post.
    expect(await mutate(r, COMMUNITY_OWNER, command, key)).toBeNull();
    const stored = await admin.query<{
      sql_null: boolean;
      json_null: boolean;
    }>(
      `SELECT result IS NULL AS sql_null,result='null'::jsonb AS json_null
       FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3`,
      [COMMUNITY_OWNER, command.type, key],
    );
    expect(stored.rows).toEqual([{ sql_null: false, json_null: true }]);
  });
  it('M5: missing receipt result cannot become a completed JSON-null result', async () => {
    const r = repositories();
    const key = 'm5-missing-result';
    await expect(
      r.transactions.run((tx) =>
        r.receipts.insertComplete(tx, COMMUNITY_OWNER, {
          operationType: 'community-delete',
          operationId: key,
          requestHash: '0'.repeat(64),
          dataTimelineId: COMMUNITY_TIMELINE,
          result: undefined,
        }),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(
      await receipt(r, COMMUNITY_OWNER, 'community-delete', key),
    ).toBeNull();
  });
  it('matches actual Mongo CRUD, member sets/counts, frozen replay and synthetic media metadata', async () => {
    const r = repositories();
    const result = await communityContract({
      mutate: async (actor, c, key) => {
        const image =
          'image' in c && c.image
            ? r.prepareSyntheticImage(actor, options(key), imageFingerprint)
            : undefined;
        const cmd = {
          ...c,
          ...('image' in c ? { image } : {}),
        } as CommunityMutation;
        const value = await mutate(r, actor, cmd, key).catch(
          (error: unknown) => {
            if (error instanceof ApplicationPgError)
              console.log(
                'COMMUNITY FAILURE',
                JSON.stringify({
                  operation: c.type,
                  category: error.category,
                  state: error.sqlState,
                }),
              );
            throw error;
          },
        );
        return c.type === 'community-update'
          ? publicCommunityResult(value)
          : value;
      },
      find: (id) => find(r, id),
      feed: (actor, page, limit, lang) => feed(r, actor, page, limit, lang),
      rename: async (actor, userName) => {
        await admin.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
          encodePayloadText(userName),
          actor,
        ]);
      },
      time: r.setTime,
    });
    expect(normalizeCommunity(result, true)).toEqual(corpus.membershipContract);
    expect(
      (await receipt(r, COMMUNITY_OWNER, 'community-create', 'create'))
        ?.requestHash,
    ).toBe(corpus.createHash);
    const sourceOrder = (corpus.contract.afterLikes as { likes: string[] })
        .likes,
      pgOrder = (result.afterLikes as { likes: string[] }).likes;
    expect(pgOrder).toEqual([COMMUNITY_OTHER, COMMUNITY_OWNER]);
    console.log(
      'REACTION ORDER PARITY LIMIT',
      JSON.stringify({
        source: sourceOrder,
        pg: pgOrder,
        policy:
          'Mongo set operators do not promise array order; PG retains M2 ordinals',
      }),
    );
  });
  it.each([0, 1])(
    'matches actual legacy save defaults and versions (%s)',
    async (index) => {
      const r = repositories(),
        fixture = corpus.legacy[index];
      r.setTime(2000);
      await admit(fixture.raw);
      const result = await edit(
        r,
        COMMUNITY_OWNER,
        fixture.raw._id as string,
        0,
        'changed',
        'legacy-' + index,
      );
      expect(
        JSON.parse(JSON.stringify(publicCommunityResult(result))) as unknown,
      ).toEqual(fixture.response);
      expect(
        JSON.parse(
          JSON.stringify(await find(r, fixture.raw._id as string)),
        ) as unknown,
      ).toEqual(fixture.stored);
    },
  );
  it('reaction preserves revision/version and touches timestamp like Mongo pipeline', async () => {
    const r = repositories();
    r.setTime(3000);
    await like(
      r,
      COMMUNITY_OTHER,
      '222222222222222222222222',
      true,
      'legacy-like',
    );
    expect(
      JSON.parse(
        JSON.stringify(await find(r, '222222222222222222222222')),
      ) as unknown,
    ).toEqual(corpus.legacyReaction);
  });
  it('compares actual filtered untied feed pagination and author refresh', async () => {
    const r = repositories();
    await admin.query('DELETE FROM lc_app.community_posts');
    for (const raw of corpus.feedRows) await admit(raw);
    for (const [i, args] of (
      [
        [1, 2, 'en'],
        [2, 2, 'en'],
        [3, 2, 'en'],
        [1, 2, 'all'],
        [1, 50, ' '],
      ] as const
    ).entries())
      expect(
        JSON.parse(
          JSON.stringify(
            await feed(r, COMMUNITY_OTHER, args[0], args[1], args[2]),
          ),
        ) as unknown,
      ).toEqual(corpus.feeds[i]);
  });
  it('six duplicate creates persist one post and complete receipt; changed hash conflicts', async () => {
    const r = repositories(),
      actor = await owner();
    const posts = await Promise.all(
      Array.from({ length: 6 }, () => create(r, actor, 'same')),
    );
    expect(new Set(posts.map((p) => p._id)).size).toBe(1);
    expect(
      (await feed(r, actor)).items.filter((p) => p.userId === actor),
    ).toHaveLength(1);
    await expect(create(r, actor, 'same', 'changed')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      status: 409,
    });
  });
  it('different actors concurrently like/unlike without lost members or count divergence', async () => {
    const r = repositories(),
      author = await owner(),
      post = await create(r, author),
      actors: string[] = [];
    for (let i = 0; i < 6; i++) actors.push(await owner());
    await Promise.all(
      actors.map((actor) => like(r, actor, post._id, true, 'same')),
    );
    let current = await find(r, post._id);
    expect(current.likesCount).toBe(6);
    expect([...current.likes!].sort()).toEqual([...actors].sort());
    await Promise.all(
      actors.slice(0, 3).map((actor) => like(r, actor, post._id, false, 'off')),
    );
    current = await find(r, post._id);
    expect(current.likesCount).toBe(3);
    expect([...current.likes!].sort()).toEqual(actors.slice(3).sort());
    expect(current.revision).toBe(0);
    expect(current.__v).toBe(0);
  });
  it('duplicate reaction keys and fresh repeated desired states preserve count/order', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner(),
      post = await create(r, a);
    await Promise.all(
      Array.from({ length: 5 }, () => like(r, b, post._id, true, 'on')),
    );
    await like(r, a, post._id, true, 'author');
    const order = (await find(r, post._id)).likes;
    await like(r, b, post._id, true, 'again');
    expect((await find(r, post._id)).likes).toEqual(order);
    await like(r, b, post._id, false, 'off');
    await like(r, b, post._id, true, 'back');
    expect((await find(r, post._id)).likes).toEqual([a, b]);
    expect((await receipt(r, b, 'community-reaction', 'on'))?.result).toEqual({
      likesCount: 1,
      likedByMe: true,
    });
  });
  it.each([true, false])(
    'opposite desired states serialize and old replay cannot invert winner (first liked=%s)',
    async (firstLiked) => {
      const r = repositories(),
        actor = await owner(),
        post = await create(r, actor),
        entered = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        const result = await r.community.mutate(
          tx,
          actor,
          { type: 'community-reaction', id: post._id, liked: firstLiked },
          options('first'),
        );
        entered.open();
        await release.promise;
        return result;
      });
      await Promise.race([entered.promise, first]);
      const second = like(r, actor, post._id, !firstLiked, 'second');
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await Promise.all([first, second]);
      const before = await find(r, post._id);
      expect(before.likesCount).toBe(firstLiked ? 0 : 1);
      await like(r, actor, post._id, firstLiked, 'first');
      expect(await find(r, post._id)).toEqual(before);
    },
  );
  it('competing edits enforce expected revision and stale requests leave no receipt', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor);
    const results = await Promise.allSettled([
      edit(r, actor, post._id, 0, 'one', 'one'),
      edit(r, actor, post._id, 0, 'two', 'two'),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { code: 'STALE_RESOURCE_REVISION', status: 409 },
    });
    expect((await find(r, post._id)).revision).toBe(1);
    const losing = results[0].status === 'rejected' ? 'one' : 'two';
    expect(await receipt(r, actor, 'community-update', losing)).toBeNull();
  });
  it.each([true, false])(
    'edit/delete lock orders retain CAS and frozen results (delete first=%s)',
    async (deleteFirst) => {
      const r = repositories(),
        actor = await owner(),
        post = await create(r, actor),
        entered = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        const c: CommunityMutation = deleteFirst
          ? { type: 'community-delete', id: post._id, expectedRevision: 0 }
          : {
              type: 'community-update',
              id: post._id,
              expectedRevision: 0,
              text: 'changed',
            };
        const result = await r.community.mutate(tx, actor, c, options('first'));
        entered.open();
        await release.promise;
        return result;
      });
      await Promise.race([entered.promise, first]);
      const second = deleteFirst
        ? edit(r, actor, post._id, 0, 'later', 'second')
        : remove(r, actor, post._id, 0, 'second');
      const checked = expect(second).rejects.toMatchObject({
        code: deleteFirst
          ? 'COMMUNITY_POST_NOT_FOUND'
          : 'STALE_RESOURCE_REVISION',
      });
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await first;
      await checked;
    },
  );
  it.each([true, false])(
    'reaction/delete acquisition orders cannot leave orphan membership (delete first=%s)',
    async (deleteFirst) => {
      const r = repositories(),
        author = await owner(),
        actor = await owner(),
        post = await create(r, author),
        entered = gate(),
        release = gate();
      const first = r.transactions.run(async (tx) => {
        const result = await r.community.mutate(
          tx,
          deleteFirst ? author : actor,
          deleteFirst
            ? { type: 'community-delete', id: post._id, expectedRevision: 0 }
            : { type: 'community-reaction', id: post._id, liked: true },
          options('first'),
        );
        entered.open();
        await release.promise;
        return result;
      });
      await Promise.race([entered.promise, first]);
      const second = deleteFirst
        ? like(r, actor, post._id, true, 'second')
        : remove(r, author, post._id, 0, 'second');
      const checked = deleteFirst
        ? expect(second).rejects.toMatchObject({
            code: 'COMMUNITY_POST_NOT_FOUND',
          })
        : expect(second).resolves.toEqual({ success: true });
      try {
        await waitForLock();
      } finally {
        release.open();
      }
      await first;
      await checked;
      expect(
        (
          await admin.query(
            'SELECT 1 FROM lc_app.community_likes WHERE post_id=$1',
            [post._id],
          )
        ).rowCount,
      ).toBe(0);
    },
  );
  it('owner is rechecked after real row wait; another author cannot edit/delete', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner(),
      post = await create(r, a),
      entered = gate(),
      release = gate();
    const maintenance = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'UPDATE lc_app.community_posts SET user_id=$1 WHERE id=$2',
        [b, post._id],
      );
      entered.open();
      await release.promise;
    });
    await Promise.race([entered.promise, maintenance]);
    const pending = edit(r, a, post._id, 0, 'unauthorized', 'edit');
    const checked = expect(pending).rejects.toMatchObject({
      code: 'COMMUNITY_POST_FORBIDDEN',
      status: 403,
    });
    try {
      await waitForLock();
    } finally {
      release.open();
    }
    await maintenance;
    await checked;
    await expect(remove(r, a, post._id, 0, 'delete')).rejects.toMatchObject({
      code: 'COMMUNITY_POST_FORBIDDEN',
    });
    expect(await receipt(r, a, 'community-update', 'edit')).toBeNull();
    expect((await find(r, post._id)).text).toBe('post');
  });
  it('deleted posts cascade likes but retain frozen creates, edits, deletes and reaction receipts', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner(),
      post = await create(r, a, 'create');
    await like(r, b, post._id, true, 'like');
    const edited = await edit(r, a, post._id, 0, 'edited', 'edit');
    await remove(r, a, post._id, 1, 'delete');
    expect(await create(r, a, 'create')).toEqual(post);
    expect(await edit(r, a, post._id, 0, 'edited', 'edit')).toEqual(edited);
    expect(await remove(r, a, post._id, 1, 'delete')).toEqual({
      success: true,
    });
    expect(await like(r, b, post._id, true, 'like')).toEqual({
      likesCount: 1,
      likedByMe: true,
    });
    await expect(like(r, b, post._id, true, 'fresh')).rejects.toMatchObject({
      code: 'COMMUNITY_POST_NOT_FOUND',
    });
    expect(
      (
        await admin.query(
          'SELECT 1 FROM lc_app.community_likes WHERE post_id=$1',
          [post._id],
        )
      ).rowCount,
    ).toBe(0);
  });
  it.each([
    'community-create',
    'community-update',
    'community-delete',
    'community-reaction',
  ] as const)(
    'callback rollback restores %s and its complete receipt',
    async (type) => {
      const r = repositories(),
        actor = await owner(),
        post = type === 'community-create' ? undefined : await create(r, actor);
      const c: CommunityMutation =
        type === 'community-create'
          ? { type, authorName: 'Stored', learningLanguage: 'en', text: 'new' }
          : type === 'community-update'
            ? { type, id: post!._id, expectedRevision: 0, text: 'changed' }
            : type === 'community-delete'
              ? { type, id: post!._id, expectedRevision: 0 }
              : { type, id: post!._id, liked: true };
      await expect(
        r.transactions.run(async (tx) => {
          await r.community.mutate(tx, actor, c, options('abort'));
          throw Error('Synthetic abort');
        }),
      ).rejects.toMatchObject({ category: 'DATABASE' });
      expect(await receipt(r, actor, type, 'abort')).toBeNull();
      if (post) {
        expect((await find(r, post._id)).text).toBe('post');
        expect((await find(r, post._id)).likesCount).toBe(0);
      } else
        expect(
          (await feed(r, actor)).items.filter((p) => p.userId === actor),
        ).toEqual([]);
    },
  );
  it('real receipt CHECK failure rolls back inserted membership and post timestamp', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor),
      before = await find(r, post._id);
    r.setTime(4000);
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
            ? values.map((value, i) => (i === 4 ? 'invalid-hash' : value))
            : values,
        ),
      );
    try {
      await expect(
        like(r, actor, post._id, true, 'failure'),
      ).rejects.toMatchObject({ category: 'CHECK', sqlState: '23514' });
    } finally {
      fault.mockRestore();
    }
    expect(await find(r, post._id)).toEqual(before);
    expect(await receipt(r, actor, 'community-reaction', 'failure')).toBeNull();
    await like(r, actor, post._id, true, 'failure');
    expect((await find(r, post._id)).likesCount).toBe(1);
  });
  it('failed post UPDATE rolls back preceding membership INSERT and failed transaction cannot commit', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor);
    const query = r.transactions.query.bind(
      r.transactions,
    ) as typeof r.transactions.query;
    const fault = jest
      .spyOn(r.transactions, 'query')
      .mockImplementation((tx, sql, values = []) =>
        sql.startsWith('UPDATE lc_app.community_posts SET updated_at')
          ? query(tx, 'SELECT 1/0')
          : query(tx, sql, values),
      );
    try {
      await expect(like(r, actor, post._id, true, 'bad')).rejects.toMatchObject(
        { sqlState: '22012' },
      );
    } finally {
      fault.mockRestore();
    }
    expect((await find(r, post._id)).likesCount).toBe(0);
    await expect(
      r.transactions.run(async (tx) => {
        await r.community.mutate(
          tx,
          actor,
          { type: 'community-reaction', id: post._id, liked: true },
          options('swallowed'),
        );
        try {
          await r.transactions.query(tx, 'SELECT 1/0');
        } catch {
          /* manager must reject COMMIT */
        }
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect((await find(r, post._id)).likesCount).toBe(0);
  });
  it('media capabilities bind composition, owner, operation and timeline; arbitrary URLs cannot be supplied', async () => {
    const r = repositories(),
      other = repositories(),
      a = await owner(),
      b = await owner(),
      cap = r.prepareSyntheticImage(a, options('image'), imageFingerprint);
    for (const [domain, actor, key] of [
      [other, a, 'image'],
      [r, b, 'image'],
      [r, a, 'other'],
    ] as const)
      await expect(
        mutate(
          domain,
          actor,
          {
            type: 'community-create',
            authorName: 'Image',
            learningLanguage: 'en',
            image: cap,
          },
          key,
        ),
      ).rejects.toMatchObject({ category: 'CHECK' });
    await expect(
      mutate(
        r,
        a,
        {
          type: 'community-create',
          authorName: 'Image',
          learningLanguage: 'en',
          image: {} as typeof cap,
        },
        'image',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    await expect(
      mutate(
        r,
        a,
        {
          type: 'community-create',
          authorName: 'Image',
          learningLanguage: 'en',
          text: 'post',
          imageUrl: 'https://objects.example.invalid/old',
        } as unknown as CommunityMutation,
        'x',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
    const post = (await mutate(
      r,
      a,
      {
        type: 'community-create',
        authorName: 'Image',
        learningLanguage: 'en',
        image: cap,
      },
      'image',
    )) as CommunityPostRecord;
    expect(post.imageUrl).toMatch(/^synthetic:\/\/community\//);
    await remove(r, a, post._id, 0, 'delete');
  });
  it.each(['remove', 'replace', 'delete'] as const)(
    'unknown existing media %s is explicitly deferred; text edits retain the reference',
    async (operation) => {
      const r = repositories(),
        actor = await owner(),
        id = nextChatId();
      await admit({
        _id: id,
        userId: actor,
        userName: 'Stored',
        learningLanguage: 'en',
        text: 'post',
        imageUrl: '/uploads/community/00000000-0000-4000-8000-000000000000.png',
        likes: [],
        likesCount: 0,
        revision: 0,
        __v: 0,
      });
      const image =
        operation === 'replace'
          ? r.prepareSyntheticImage(actor, options('media'), imageFingerprint)
          : undefined;
      const c: CommunityMutation =
        operation === 'delete'
          ? { type: 'community-delete', id, expectedRevision: 0 }
          : {
              type: 'community-update',
              id,
              expectedRevision: 0,
              removeImage: operation === 'remove',
              image,
            };
      await expect(mutate(r, actor, c, 'media')).rejects.toMatchObject({
        code: 'MEDIA_INTEGRATION_REQUIRED',
        status: 503,
      });
      expect((await find(r, id)).revision).toBe(0);
      expect(await receipt(r, actor, c.type, 'media')).toBeNull();
      await edit(r, actor, id, 0, 'safe', 'text-only');
      expect((await find(r, id)).imageUrl).toContain('/uploads/community/');
    },
  );
  it('synthetic image metadata and frozen replay remain atomic across rollback', async () => {
    const r = repositories(),
      actor = await owner(),
      cap = r.prepareSyntheticImage(actor, options('image'), imageFingerprint),
      c: CommunityMutation = {
        type: 'community-create',
        authorName: 'Image',
        learningLanguage: 'en',
        image: cap,
        text: null,
      };
    await expect(
      r.transactions.run(async (tx) => {
        await r.community.mutate(tx, actor, c, options('image'));
        throw Error('Synthetic abort');
      }),
    ).rejects.toMatchObject({ category: 'DATABASE' });
    expect(await receipt(r, actor, 'community-create', 'image')).toBeNull();
    const post = (await mutate(r, actor, c, 'image')) as CommunityPostRecord;
    expect(post.text).toBeNull();
    expect(await mutate(r, actor, c, 'image')).toEqual(post);
    await expect(
      mutate(
        r,
        actor,
        {
          type: 'community-update',
          id: post._id,
          expectedRevision: 0,
          removeImage: true,
        },
        'empty',
      ),
    ).rejects.toMatchObject({ code: 'POST_CONTENT_REQUIRED' });
    expect((await find(r, post._id)).revision).toBe(0);
  });
  it('pagination is bounded and deterministic within tied keys without promising Mongo natural order', async () => {
    const r = repositories(),
      actor = await owner();
    for (let i = 0; i < 7; i++) await create(r, actor, 'post-' + i);
    const all = (await feed(r, actor, 1, 50)).items.filter(
      (p) => p.userId === actor,
    );
    expect(all.map((p) => p._id)).toEqual(
      [...all.map((p) => p._id)].sort().reverse(),
    );
    const first = await feed(r, actor, 1, 2),
      again = await feed(r, actor, 1, 2),
      second = await feed(r, actor, 2, 2);
    expect(first).toEqual(again);
    expect(
      first.items.every((p) => !second.items.some((q) => q._id === p._id)),
    ).toBe(true);
  });
  it.each([
    [0, 10],
    [1, 0],
    [1, 51],
    [10001, 10],
    [1.5, 10],
    [1, NaN],
  ])('rejects invalid page/limit %s/%s', async (page, limit) => {
    const r = repositories();
    await expect(feed(r, COMMUNITY_OWNER, page, limit)).rejects.toMatchObject({
      category: 'CHECK',
    });
  });
  it.each([undefined, null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'requires valid expectedRevision %s before mutation',
    async (revision) => {
      const r = repositories(),
        actor = await owner(),
        post = await create(r, actor);
      await expect(
        edit(r, actor, post._id, revision as number, 'changed', 'bad'),
      ).rejects.toMatchObject({
        code: 'INVALID_RESOURCE_REVISION',
        status: 400,
      });
      expect((await find(r, post._id)).revision).toBe(0);
    },
  );
  it('empty updates still advance edit revision and overflow/empty content never succeed', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor);
    await edit(r, actor, post._id, 0, undefined, 'noop');
    expect((await find(r, post._id)).revision).toBe(1);
    await expect(
      edit(r, actor, post._id, 1, '', 'empty'),
    ).rejects.toMatchObject({ code: 'POST_CONTENT_REQUIRED' });
    await admin.query(
      'UPDATE lc_app.community_posts SET revision=$1 WHERE id=$2',
      [Number.MAX_SAFE_INTEGER, post._id],
    );
    await expect(
      edit(r, actor, post._id, Number.MAX_SAFE_INTEGER, 'changed', 'overflow'),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect((await find(r, post._id)).revision).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('invalid IDs, Unicode and overposted fields fail explicitly; malicious values round trip', async () => {
    const r = repositories(),
      actor = await owner();
    const text = "'; SELECT pg_sleep(10); -- \\ \0 " + '😀'.repeat(900),
      post = await create(r, actor, 'codec', text);
    expect((await find(r, post._id)).text).toBe(text);
    for (const invalid of ['x'.repeat(1001), '😀'.repeat(1001), '\ud800'])
      await expect(create(r, actor, 'bad', invalid)).rejects.toMatchObject({
        category: 'CHECK',
      });
    await expect(
      edit(r, actor, "' OR 1=1 --", 0, 'x', 'bad-id'),
    ).rejects.toMatchObject({ code: 'INVALID_POST_ID', status: 400 });
    await expect(
      like(r, actor, nextChatId(), true, 'missing'),
    ).rejects.toMatchObject({ code: 'COMMUNITY_POST_NOT_FOUND' });
    await expect(
      mutate(
        r,
        actor,
        {
          type: 'community-reaction',
          id: post._id,
          liked: 'true',
        } as unknown as CommunityMutation,
        'bad-like',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('captures mutable commands/admission before waits and isolates returned frozen JSON', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor),
      held = gate(),
      release = gate();
    const first = r.transactions.run(async (tx) => {
      await r.transactions.query(
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [actor],
      );
      held.open();
      await release.promise;
    });
    await held.promise;
    const c: CommunityMutation = {
        type: 'community-update',
        id: post._id,
        expectedRevision: 0,
        text: 'original',
      },
      admission = options('captured');
    const pending = r.transactions.run((tx) =>
      r.community.mutate(tx, actor, c, admission),
    );
    try {
      await waitForLock();
      c.text = 'changed';
      c.expectedRevision = 99;
      admission.operationId = 'changed';
      admission.dataTimelineId = '22222222-2222-4222-8222-222222222222';
    } finally {
      release.open();
    }
    await first;
    const result = (await pending) as CommunityPostRecord;
    expect(result.text).toBe('original');
    result.text = 'output mutation';
    expect(
      (
        (await edit(
          r,
          actor,
          post._id,
          0,
          'original',
          'captured',
        )) as CommunityPostRecord
      ).text,
    ).toBe('original');
    expect(await receipt(r, actor, 'community-update', 'changed')).toBeNull();
  });
  it('accessor/prototype commands cannot run getters or change scope', async () => {
    const r = repositories(),
      actor = await owner(),
      getter = jest.fn(() => 'stolen'),
      c = {
        type: 'community-create',
        authorName: 'Stored',
        learningLanguage: 'en',
        text: 'valid',
      };
    Object.defineProperty(c, 'text', { get: getter });
    await expect(
      mutate(r, actor, c as CommunityMutation, 'accessor'),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect(getter).not.toHaveBeenCalled();
    await expect(
      mutate(
        r,
        actor,
        {
          type: 'community-create',
          authorName: 'Stored',
          learningLanguage: 'en',
          text: 'post',
          userId: COMMUNITY_OTHER,
        } as unknown as CommunityMutation,
        'owner',
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('normalized membership enforces FK, uniqueness, ordered ordinals and receipt immutability', async () => {
    const r = repositories(),
      a = await owner(),
      b = await owner(),
      post = await create(r, a);
    await like(r, b, post._id, true, 'like');
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.community_likes(post_id,user_id,ordinal) VALUES($1,$2,$3)',
          [post._id, b, 1],
        ),
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE' });
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.community_likes(post_id,user_id,ordinal) VALUES($1,$2,$3)',
          [post._id, a, 0],
        ),
      ),
    ).rejects.toMatchObject({ category: 'UNIQUE' });
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'INSERT INTO lc_app.community_likes(post_id,user_id,ordinal) VALUES($1,$2,$3)',
          [post._id, nextChatId(), 1],
        ),
      ),
    ).rejects.toMatchObject({ category: 'FOREIGN_KEY' });
    await expect(
      r.transactions.run((tx) =>
        r.transactions.query(
          tx,
          'DELETE FROM lc_app.mutation_receipts WHERE user_id=$1',
          [a],
        ),
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(
      r.transactions.run((tx) =>
        r.receipts.findReceipt(
          tx,
          a,
          'ai-send' as CommunityOperationType,
          'key',
        ),
      ),
    ).rejects.toMatchObject({ category: 'CHECK' });
  });
  it('legacy null likes are preserved on read and normalized only by explicit reaction; invalid duplicates are blocked', async () => {
    const r = repositories(),
      actor = await owner(),
      id = nextChatId();
    await admit({
      _id: id,
      userId: actor,
      userName: 'Stored',
      learningLanguage: 'en',
      text: 'nulls',
      likes: null,
      likesCount: null,
      revision: null,
      __v: null,
    });
    expect((await find(r, id)).likes).toBeNull();
    await like(r, actor, id, true, 'normalize');
    const post = await find(r, id);
    expect(post.likes).toEqual([actor]);
    expect(post.likesCount).toBe(1);
    expect(post.revision).toBeNull();
    expect(post.__v).toBeNull();
    await expect(
      admit({
        _id: nextChatId(),
        userId: actor,
        userName: 'Stored',
        learningLanguage: 'en',
        text: 'bad',
        likes: [actor, actor],
        likesCount: -10,
      }),
    ).rejects.toThrow('Unsupported fixture membership/count');
  });
  it('requires explicit live transaction participation and fails read-only writes', async () => {
    const r = repositories(),
      other = repositories(),
      actor = await owner();
    let completed!: FoundationTx;
    await expect(
      other.transactions.run((tx) => r.community.feed(tx, actor)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    await r.transactions.run((tx) => {
      completed = tx;
      return Promise.resolve();
    });
    await expect(r.community.feed(completed, actor)).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
    await expect(
      r.transactions.run(
        (tx) =>
          r.community.mutate(
            tx,
            actor,
            {
              type: 'community-create',
              authorName: 'Stored',
              learningLanguage: 'en',
              text: 'post',
            },
            options('readonly'),
          ),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    expect(() => createDisposableCommunity(r.db, undefined)).toThrow(
      'APPLICATION_PG_DISABLED',
    );
  });
  it('lock timeout cleans up and a later same-key attempt can succeed', async () => {
    const blocker = repositories(),
      r = repositories({ APPLICATION_PG_LOCK_MS: '50' }),
      actor = await owner(),
      post = await create(r, actor),
      held = gate(),
      release = gate();
    const first = blocker.transactions.run(async (tx) => {
      await blocker.transactions.query(
        tx,
        'SELECT id FROM lc_app.community_posts WHERE id=$1 FOR UPDATE',
        [post._id],
      );
      held.open();
      await release.promise;
    });
    await held.promise;
    try {
      await expect(
        like(r, actor, post._id, true, 'wait'),
      ).rejects.toMatchObject({ category: 'TIMEOUT' });
    } finally {
      release.open();
    }
    await first;
    expect(await receipt(r, actor, 'community-reaction', 'wait')).toBeNull();
    await like(r, actor, post._id, true, 'wait');
    expect(r.db.metrics()).toMatchObject({ waiting: 0, leased: 0 });
  });
  it('review: repeating an existing desired like must not allocate an overflowing ordinal', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor);
    await like(r, actor, post._id, true, 'initial');
    await admin.query(
      'UPDATE lc_app.community_likes SET ordinal=$1 WHERE post_id=$2',
      [Number.MAX_SAFE_INTEGER, post._id],
    );
    expect(await like(r, actor, post._id, true, 'repeat')).toEqual({
      likesCount: 1,
      likedByMe: true,
    });
    const other = await owner();
    await expect(
      like(r, other, post._id, true, 'overflow'),
    ).rejects.toMatchObject({ category: 'CHECK' });
    expect((await find(r, post._id)).likes).toEqual([actor]);
    expect(
      await receipt(r, other, 'community-reaction', 'overflow'),
    ).toBeNull();
  });
  it('review: synthetic media evidence cannot be forged to admit a real-looking deletion reference', () => {
    const media = new SyntheticCommunityMedia();
    expect(() =>
      media.link({
        ...imageFingerprint,
        url: '/uploads/community/00000000-0000-4000-8000-000000000000.png',
      }),
    ).toThrow('APPLICATION_PG_CHECK');
    expect(() =>
      media.assertSyntheticRemoval(
        '/uploads/community/00000000-0000-4000-8000-000000000000.png',
      ),
    ).toThrow('APPLICATION_PG_CHECK');
  });
  it('review: missing resource IDs are rejected before any SQL rather than reported missing', async () => {
    const r = repositories(),
      actor = await owner();
    const query = jest.spyOn(r.transactions, 'query');
    await expect(
      mutate(
        r,
        actor,
        {
          type: 'community-delete',
          expectedRevision: 0,
        } as unknown as CommunityMutation,
        'missing-id',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_POST_ID', status: 400 });
    expect(query).not.toHaveBeenCalled();
  });
  it('reference reader matches actual shared-reference existence across all authors', async () => {
    const r = repositories(),
      states: boolean[] = [];
    for (const raw of corpus.referenceRows) await admit(raw);
    const url = corpus.referenceRows[0].imageUrl as string;
    states.push(
      await r.transactions.run((tx) => r.references.exists(tx, url), {
        readOnly: true,
      }),
    );
    await admin.query('DELETE FROM lc_app.community_posts WHERE id=$1', [
      corpus.referenceRows[0]._id,
    ]);
    states.push(
      await r.transactions.run((tx) => r.references.exists(tx, url), {
        readOnly: true,
      }),
    );
    await admin.query('DELETE FROM lc_app.community_posts WHERE id=$1', [
      corpus.referenceRows[1]._id,
    ]);
    states.push(
      await r.transactions.run((tx) => r.references.exists(tx, url), {
        readOnly: true,
      }),
    );
    expect(states).toEqual(corpus.referenceStates);
  });
  it('reference role can only inspect reference columns and cannot read content or mutate posts', async () => {
    const r = repositories(),
      actor = await owner(),
      post = await create(r, actor);
    const url = new URL('postgresql://app-postgres/' + name);
    url.username = 'lc_app_reference';
    url.password = password('reference');
    const db = new ApplicationDatabase(
      config({ APPLICATION_DATABASE_URL: url.toString() }),
    );
    pools.push(db);
    const reader = createDisposableCommunityReferenceReader(
      db,
      'synthetic-community-reference-tests',
    );
    expect(
      await reader.transactions.run(
        (tx) => reader.references.exists(tx, 'unreferenced'),
        { readOnly: true },
      ),
    ).toBe(false);
    for (const sql of [
      'SELECT body_text FROM lc_app.community_posts',
      'UPDATE lc_app.community_posts SET image_url=image_url',
      'SELECT password_hash FROM lc_app.users',
    ])
      await expect(
        reader.transactions.run((tx) => reader.transactions.query(tx, sql)),
      ).rejects.toMatchObject({ category: 'PERMISSION', sqlState: '42501' });
    expect(() =>
      createDisposableCommunityReferenceReader(
        r.db,
        'synthetic-community-reference-tests',
      ),
    ).toThrow('APPLICATION_PG_DISABLED');
    expect(() =>
      createDisposableCommunity(db, 'synthetic-community-tests'),
    ).toThrow('APPLICATION_PG_DISABLED');
    expect((await find(r, post._id)).text).toBe('post');
  });
  it('reference checks preserve exact encoded values, reject invalid input and require the right live transaction', async () => {
    const r = repositories(),
      other = repositories(),
      actor = await owner(),
      id = nextChatId(),
      url = "'; SELECT pg_sleep(10); -- \\ \0";
    await admit({
      _id: id,
      userId: actor,
      userName: 'Stored',
      learningLanguage: 'en',
      text: 'ref',
      imageUrl: url,
      likes: [],
      likesCount: 0,
      revision: 0,
      __v: 0,
    });
    expect(await r.transactions.run((tx) => r.references.exists(tx, url))).toBe(
      true,
    );
    expect(
      await r.transactions.run((tx) => r.references.exists(tx, url + 'x')),
    ).toBe(false);
    for (const invalid of ['', undefined, '\ud800'])
      await expect(
        r.transactions.run((tx) => r.references.exists(tx, invalid as string)),
      ).rejects.toMatchObject({ category: 'CHECK' });
    await expect(
      other.transactions.run((tx) => r.references.exists(tx, url)),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
    let completed!: FoundationTx;
    await r.transactions.run((tx) => {
      completed = tx;
      return Promise.resolve();
    });
    await expect(r.references.exists(completed, url)).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
  });
});
