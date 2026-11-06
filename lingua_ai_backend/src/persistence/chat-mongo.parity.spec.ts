import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createConnection,
  Types,
  type Connection,
  type Model,
  type ClientSession,
} from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { ConfigService } from '@nestjs/config';
import { AiCoachService } from '../ai-coach/ai-coach.service';
import {
  ChatMessage,
  ChatMessageSchema,
} from '../ai-coach/schemas/chat-message.schema';
import {
  ChatBarrier,
  ChatBarrierSchema,
} from '../ai-coach/schemas/chat-barrier.schema';
import {
  MutationReceipts,
  MutationReceipt,
  MutationReceiptSchema,
} from '../common/mutation-receipt';
import { User, UserSchema } from '../users/schemas/user.schema';
import { MutationTimeline } from '../operations/mutation-timeline';
import {
  CHAT_NOW,
  CHAT_OWNER,
  CHAT_OTHER,
  CHAT_TIMELINE,
  chatContract,
  normalizeChatContract,
  syntheticReply,
} from './chat-contract.test-support';

describe('synthetic Mongo chat contract oracle', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet, connection: Connection;
  let messages: Model<ChatMessage>,
    barriers: Model<ChatBarrier>,
    receipts: Model<MutationReceipt>,
    users: Model<User>;
  let service: AiCoachService,
    calls = 0;
  const corpus: Record<string, unknown> = { source: 'synthetic-mongo-chat-v1' };
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    messages = connection.model('ChatMessage', ChatMessageSchema);
    barriers = connection.model('ChatBarrier', ChatBarrierSchema);
    receipts = connection.model('MutationReceipt', MutationReceiptSchema);
    users = connection.model('User', UserSchema);
    await Promise.all([
      messages.init(),
      barriers.init(),
      receipts.init(),
      users.init(),
    ]);
    jest.useFakeTimers({
      now: CHAT_NOW,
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
    const timeline = {
      admission: () =>
        Promise.resolve({
          dataTimelineId: CHAT_TIMELINE,
          legacyReceipts: false,
        }),
      transaction: (
        _name: string,
        work: (session: ClientSession) => Promise<unknown>,
      ) => connection.transaction(work),
      assertReceipt: (
        r: Parameters<MutationTimeline['assertReceipt']>[0],
        s: Parameters<MutationTimeline['assertReceipt']>[1],
      ) => MutationTimeline.prototype.assertReceipt(r, s),
    };
    const ledger = new MutationReceipts(
      receipts,
      timeline as unknown as MutationTimeline,
    );
    service = new AiCoachService(
      { get: () => undefined } as unknown as ConfigService,
      messages,
      users,
      ledger,
      barriers,
    );
    jest
      .spyOn(
        service as unknown as { generateReply: typeof syntheticReply },
        'generateReply',
      )
      .mockImplementation((message, language, target) => {
        calls++;
        return syntheticReply(message, language, target);
      });
    await users.create(
      [CHAT_OWNER, CHAT_OTHER].map((_id, i) => ({
        _id: new Types.ObjectId(_id),
        name: 'Synthetic chat owner',
        email: `chat-${i}@example.invalid`,
        passwordHash: randomBytes(32).toString('hex'),
      })),
    );
  });
  afterAll(async () => {
    jest.useRealTimers();
    if (process.env.APPLICATION_PG_EXPORT_CHAT_PARITY === 'true') {
      const dir = resolve(
        __dirname,
        '../../../.release-validation/migration-m3-b4',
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
  it('captures pair persistence, canonical hash, frozen send/clear replay and owner isolation', async () => {
    corpus.contract = await chatContract({
      send: (owner, input, key) =>
        service.sendMessage(
          owner,
          input.message,
          input.language,
          input.targetLanguage,
          key,
        ),
      clear: (owner, language, key) =>
        service.clearHistory(owner, language, key),
      history: (owner, language) =>
        service.getHistory(owner, language as string),
      barrier: async (owner, language) =>
        (
          await barriers.findOne({ userId: owner, targetLanguage: language })
        )?.toObject(),
    });
    corpus.calls = calls;
    expect(calls).toBe(4);
    const receipt = await receipts.findOne({
      userId: CHAT_OWNER,
      operationType: 'ai-send',
      operationId: 'send',
    });
    corpus.hash = receipt!.requestHash;
    expect(receipt!.result).toBeDefined();
  });
  it('captures latest-50 ordering, exact tied IDs, aliases, half-pairs and null/missing dates', async () => {
    await messages.deleteMany({ userId: CHAT_OTHER });
    const raw = Array.from({ length: 60 }, (_, i) => ({
      _id: new Types.ObjectId((i + 1).toString(16).padStart(24, '0')),
      userId: new Types.ObjectId(CHAT_OTHER),
      targetLanguage: i % 2 ? 'English' : 'en',
      role: 'user' as const,
      message: 'fixture-' + i,
      createdAt: CHAT_NOW,
      updatedAt: CHAT_NOW,
      __v: 0,
    }));
    const extras = [
      {
        _id: new Types.ObjectId('fffffffffffffffffffffff1'),
        userId: new Types.ObjectId(CHAT_OTHER),
        targetLanguage: 'en',
        role: 'assistant' as const,
        message: 'missing date',
      },
      {
        _id: new Types.ObjectId('fffffffffffffffffffffff2'),
        userId: new Types.ObjectId(CHAT_OTHER),
        targetLanguage: 'en',
        role: 'user' as const,
        message: 'null date',
        createdAt: null,
        updatedAt: null,
        __v: null,
      },
      {
        _id: new Types.ObjectId('fffffffffffffffffffffff3'),
        userId: new Types.ObjectId(CHAT_OTHER),
        targetLanguage: 'de',
        role: 'assistant' as const,
        message: 'other language',
        createdAt: new Date(CHAT_NOW.getTime() + 1000),
      },
    ];
    await messages.collection.insertMany([...raw, ...extras]);
    corpus.historyRows = JSON.parse(
      JSON.stringify([...raw, ...extras]),
    ) as unknown;
    const history = await service.getHistory(CHAT_OTHER, 'en');
    corpus.history = JSON.parse(JSON.stringify(history)) as unknown;
    expect(history).toHaveLength(50);
    expect(history[0].message).toBe('fixture-10');
    expect(history[49].message).toBe('fixture-59');
    await messages.deleteMany({
      userId: CHAT_OTHER,
      createdAt: { $type: 'date' },
    });
    corpus.nullHistory = JSON.parse(
      JSON.stringify(await service.getHistory(CHAT_OTHER, 'en')),
    ) as unknown;
  });
  it('captures missing barrier revision increment without invented version and preserves raw alias barrier', async () => {
    await messages.deleteMany({ userId: CHAT_OTHER });
    await barriers.deleteMany({ userId: CHAT_OTHER });
    const raw = [
      {
        _id: new Types.ObjectId('eeeeeeeeeeeeeeeeeeeeeee1'),
        userId: CHAT_OTHER,
        targetLanguage: 'en',
      },
      {
        _id: new Types.ObjectId('eeeeeeeeeeeeeeeeeeeeeee2'),
        userId: CHAT_OTHER,
        targetLanguage: 'English',
        revision: 7,
        __v: 3,
      },
    ];
    await barriers.collection.insertMany(raw);
    corpus.barrierRows = JSON.parse(JSON.stringify(raw)) as unknown;
    corpus.legacyClear = await service.clearHistory(
      CHAT_OTHER,
      'en',
      'legacy-clear',
    );
    corpus.legacyBarriers = JSON.parse(
      JSON.stringify(
        await barriers.find({ userId: CHAT_OTHER }).sort({ _id: 1 }),
      ),
    ) as unknown;
    expect((corpus.legacyBarriers as { revision: number }[])[0].revision).toBe(
      1,
    );
  });
  it('rejects missing operation keys and changed input without additional provider work', async () => {
    const before = calls;
    await expect(
      service.sendMessage(CHAT_OWNER, 'changed', 'tr', 'en', 'send'),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    await expect(service.clearHistory(CHAT_OWNER, 'en')).rejects.toMatchObject({
      response: { code: 'INVALID_OPERATION_ID' },
    });
    expect(calls).toBe(before);
    corpus.errors = normalizeChatContract({
      changed: 'IDEMPOTENCY_CONFLICT',
      missingKey: 'INVALID_OPERATION_ID',
    });
  });
  it('review: records source ill-formed UTF-16 conversion instead of claiming byte parity', async () => {
    const first: unknown = await service.sendMessage(
      CHAT_OWNER,
      '\ud800',
      'en',
      'en',
      'surrogate',
    );
    const replay: unknown = await service.sendMessage(
      CHAT_OWNER,
      '\ud800',
      'en',
      'en',
      'surrogate',
    );
    const stored = await messages.find({
      userId: CHAT_OWNER,
      role: 'user',
      message: '\ufffd',
    });
    corpus.illFormedUnicode = {
      first: normalizeChatContract(first),
      replay: normalizeChatContract(replay),
      stored: JSON.parse(JSON.stringify(stored)) as unknown,
    };
    expect(stored).toHaveLength(1);
  });
});
