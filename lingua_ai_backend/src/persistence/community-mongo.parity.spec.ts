import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createConnection,
  Types,
  type Model,
  type Connection,
  type ClientSession,
} from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { CommunityService } from '../community/community.service';
import type { CommunityImageStorage } from '../community/community-image.storage';
import {
  CommunityPostSchema,
  type CommunityPostDocument,
} from '../community/schemas/community-post.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  MutationReceipts,
  MutationReceipt,
  MutationReceiptSchema,
} from '../common/mutation-receipt';
import { MutationTimeline } from '../operations/mutation-timeline';
import {
  COMMUNITY_NOW,
  COMMUNITY_OWNER,
  COMMUNITY_OTHER,
  COMMUNITY_THIRD,
  COMMUNITY_TIMELINE,
  communityContract,
  normalizeCommunity,
  publicCommunityResult,
  syntheticImageBytes,
  type CommunityContractCommand,
} from './community-contract.test-support';

describe('synthetic actual Mongo Community contract', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet,
    connection: Connection,
    posts: Model<CommunityPostDocument>,
    users: Model<User>,
    receipts: Model<MutationReceipt>,
    service: CommunityService,
    mutations: MutationReceipts;
  let stores = 0;
  const mediaTrace: { kind: string; url: string }[] = [];
  const corpus: Record<string, unknown> = {
    source: 'synthetic-mongo-community-v1',
  };
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    posts = connection.model<CommunityPostDocument>(
      'CommunityPost',
      CommunityPostSchema,
    );
    users = connection.model('User', UserSchema);
    receipts = connection.model('MutationReceipt', MutationReceiptSchema);
    await Promise.all([posts.init(), users.init(), receipts.init()]);
    jest.useFakeTimers({
      now: COMMUNITY_NOW,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setTimeout',
        'clearTimeout',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'performance',
        'hrtime',
      ],
    });
    const scope = { dataTimelineId: COMMUNITY_TIMELINE, legacyReceipts: false };
    const timeline = {
      admission: () => Promise.resolve(scope),
      run: (_scope: unknown, work: () => Promise<unknown>) => work(),
      transaction: (
        _name: string,
        work: (session: ClientSession) => Promise<unknown>,
      ) => connection.transaction(work),
      assertReceipt: (
        r: Parameters<MutationTimeline['assertReceipt']>[0],
        s: Parameters<MutationTimeline['assertReceipt']>[1],
      ) => MutationTimeline.prototype.assertReceipt(r, s),
      fresh: () => Promise.resolve(scope),
    };
    const media = {
      shared: () => false,
      store: () => {
        stores++;
        return Promise.resolve(
          'synthetic://community/' + randomUUID() + '.png',
        );
      },
      prepareDelete: (url: string | undefined) => {
        if (url) mediaTrace.push({ kind: 'prepareDelete', url });
        return Promise.resolve();
      },
      retain: (url: string) => {
        mediaTrace.push({ kind: 'retain', url });
        return Promise.resolve();
      },
      cleanup: (url: string) => {
        mediaTrace.push({ kind: 'cleanup', url });
        return Promise.resolve();
      },
    };
    mutations = new MutationReceipts(
      receipts,
      timeline as unknown as MutationTimeline,
    );
    service = new CommunityService(
      posts,
      users,
      mutations,
      media as unknown as CommunityImageStorage,
    );
    await users.create(
      [COMMUNITY_OWNER, COMMUNITY_OTHER, COMMUNITY_THIRD].map((_id, i) => ({
        _id: new Types.ObjectId(_id),
        name: 'User ' + i,
        email: `community-${i}@example.invalid`,
        passwordHash: randomBytes(32).toString('hex'),
      })),
    );
  });
  afterAll(async () => {
    jest.useRealTimers();
    if (process.env.APPLICATION_PG_EXPORT_COMMUNITY_PARITY === 'true') {
      const dir = resolve(
        __dirname,
        '../../../.release-validation/migration-m3-b5',
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        resolve(dir, 'mongo-parity.json'),
        JSON.stringify(corpus, null, 2) + '\n',
      );
    }
    await connection?.close();
    await replica?.stop();
  });
  const mutate = async (
    owner: string,
    c: CommunityContractCommand,
    key: string,
  ): Promise<unknown> => {
    const file =
      'image' in c && c.image
        ? ({
            buffer: syntheticImageBytes,
            mimetype: 'image/png',
            originalname: 'fixture.png',
          } as Express.Multer.File)
        : undefined;
    if (c.type === 'community-create')
      return service.create(
        owner,
        c.authorName,
        c.learningLanguage,
        c.text as string | undefined,
        file,
        key,
      );
    if (c.type === 'community-update')
      return publicCommunityResult(
        await service.update(
          c.id,
          owner,
          c.text as string | undefined,
          c.removeImage,
          file,
          key,
          c.expectedRevision,
        ),
      );
    if (c.type === 'community-delete')
      return service.delete(c.id, owner, key, c.expectedRevision);
    return service.setLike(c.id, owner, c.liked, key);
  };
  it('captures CRUD, desired reactions, frozen replay, author refresh and synthetic media metadata', async () => {
    const result = await communityContract({
      mutate,
      feed: (owner, page, limit, lang) =>
        service.findAll(owner, page, limit, lang),
      find: async (id): Promise<unknown> =>
        (await service.findOne(id)).toObject(),
      rename: async (owner, name) => {
        await users.updateOne({ _id: owner }, { $set: { name } });
      },
      time: (ms) => {
        jest.setSystemTime(new Date(COMMUNITY_NOW.getTime() + ms));
      },
    });
    corpus.contract = normalizeCommunity(result);
    corpus.membershipContract = normalizeCommunity(result, true);
    corpus.stores = stores;
    corpus.mediaTrace = normalizeCommunity(mediaTrace);
    expect(stores).toBe(2);
    expect(await posts.countDocuments()).toBe(0);
    corpus.createHash = (await receipts.findOne({
      operationId: 'create',
      operationType: 'community-create',
    }))!.requestHash;
  });
  it('captures legacy scalar defaults, array versions, nullable revision and reaction timestamp behavior', async () => {
    const raw = [
      {
        _id: new Types.ObjectId('111111111111111111111111'),
        userId: COMMUNITY_OWNER,
        userName: 'Legacy',
        learningLanguage: 'English',
        text: 'legacy',
      },
      {
        _id: new Types.ObjectId('222222222222222222222222'),
        userId: COMMUNITY_OWNER,
        userName: 'Legacy',
        learningLanguage: 'English',
        text: 'legacy',
        likes: [],
        likesCount: 0,
        revision: null,
        __v: 7,
        createdAt: null,
        updatedAt: null,
      },
    ];
    await posts.collection.insertMany(raw);
    const rows: unknown[] = [];
    for (const [i, row] of raw.entries()) {
      jest.setSystemTime(new Date(COMMUNITY_NOW.getTime() + 2000));
      const response = await mutate(
        COMMUNITY_OWNER,
        {
          type: 'community-update',
          id: row._id.toHexString(),
          expectedRevision: 0,
          text: 'changed',
        },
        'legacy-' + i,
      );
      rows.push({
        raw: JSON.parse(JSON.stringify(row)) as unknown,
        response: JSON.parse(JSON.stringify(response)) as unknown,
        stored: JSON.parse(
          JSON.stringify(await posts.collection.findOne({ _id: row._id })),
        ) as unknown,
      });
    }
    corpus.legacy = rows;
    jest.setSystemTime(new Date(COMMUNITY_NOW.getTime() + 3000));
    await mutate(
      COMMUNITY_OTHER,
      {
        type: 'community-reaction',
        id: '222222222222222222222222',
        liked: true,
      },
      'legacy-like',
    );
    corpus.legacyReaction = JSON.parse(
      JSON.stringify(
        await posts.collection.findOne({
          _id: new Types.ObjectId('222222222222222222222222'),
        }),
      ),
    ) as unknown;
  });
  it('captures feed filters, untied pagination and field/author fallbacks', async () => {
    await posts.deleteMany({});
    const raw = Array.from({ length: 6 }, (_, i) => ({
      _id: new Types.ObjectId((i + 10).toString(16).padStart(24, '0')),
      userId: i % 2 ? COMMUNITY_OWNER : COMMUNITY_OTHER,
      userName: 'Stored',
      learningLanguage: i % 3 ? 'English' : 'de',
      text: 'row-' + i,
      likes: [COMMUNITY_OTHER],
      likesCount: 1,
      revision: 0,
      __v: 0,
      createdAt: new Date(COMMUNITY_NOW.getTime() + i * 100),
      updatedAt: new Date(COMMUNITY_NOW),
    }));
    await posts.collection.insertMany(raw);
    corpus.feedRows = JSON.parse(JSON.stringify(raw)) as unknown;
    corpus.feeds = [];
    for (const args of [
      [1, 2, 'en'],
      [2, 2, 'en'],
      [3, 2, 'en'],
      [1, 2, 'all'],
      [1, 50, ' '],
    ] as const)
      (corpus.feeds as unknown[]).push(
        JSON.parse(
          JSON.stringify(
            await service.findAll(COMMUNITY_OTHER, args[0], args[1], args[2]),
          ),
        ) as unknown,
      );
    expect((corpus.feeds as { items: unknown[] }[])[0].items).toHaveLength(2);
  });
  it('records source legacy reaction repair that normalized PG admission must not silently fabricate', async () => {
    const raw = {
      userId: COMMUNITY_OWNER,
      userName: 'Legacy',
      learningLanguage: 'en',
      text: 'duplicates',
      likes: [COMMUNITY_OWNER, COMMUNITY_OWNER, COMMUNITY_OTHER],
      likesCount: -10,
    };
    const post = await posts.collection.insertOne(raw);
    const result = await service.setLike(
      post.insertedId.toHexString(),
      COMMUNITY_OWNER,
      false,
      'repair',
    );
    corpus.duplicateRepair = {
      result,
      stored: JSON.parse(
        JSON.stringify(await posts.findById(post.insertedId)),
      ) as unknown,
    };
    expect(result).toEqual({ likesCount: 1, likedByMe: false });
  });
  it('records shared media reference existence across authors without authorizing cleanup', async () => {
    const url = '/uploads/community/shared-fixture.png',
      raw = [COMMUNITY_OWNER, COMMUNITY_OTHER].map((userId, i) => ({
        _id: new Types.ObjectId((i + 100).toString(16).padStart(24, '0')),
        userId,
        userName: 'Stored',
        learningLanguage: 'en',
        text: 'reference',
        imageUrl: url,
        likes: [],
        likesCount: 0,
        revision: 0,
        __v: 0,
      }));
    await posts.collection.insertMany(raw);
    corpus.referenceRows = JSON.parse(JSON.stringify(raw)) as unknown;
    const before = !!(await posts.exists({ imageUrl: url }));
    await posts.deleteOne({ _id: raw[0]._id });
    const shared = !!(await posts.exists({ imageUrl: url }));
    await posts.deleteOne({ _id: raw[1]._id });
    const after = !!(await posts.exists({ imageUrl: url }));
    corpus.referenceStates = [before, shared, after];
    expect(corpus.referenceStates).toEqual([true, true, false]);
  });
  it('M5: actual Mongo receipts persist and replay an explicit null result once', async () => {
    const key = 'm5-json-null-result';
    let calls = 0;
    const execute = () =>
      mutations.execute(
        COMMUNITY_OWNER,
        key,
        'community-delete',
        { id: 'ffffffffffffffffffffffff', expectedRevision: 0 },
        () => {
          calls++;
          return Promise.resolve(null);
        },
      );
    expect(await execute()).toBeNull();
    expect(await execute()).toBeNull();
    expect(calls).toBe(1);
    const stored = await receipts
      .findOne({
        userId: COMMUNITY_OWNER,
        operationType: 'community-delete',
        operationId: key,
      })
      .lean();
    expect(stored).toHaveProperty('result', null);
    expect(stored?.dataTimelineId).toBe(COMMUNITY_TIMELINE);
  });
});
