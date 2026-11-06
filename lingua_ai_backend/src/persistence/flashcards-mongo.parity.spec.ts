import { randomBytes } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateFlashcardDto } from '../flashcards/dto/create-flashcard.dto';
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
import { FlashcardsService } from '../flashcards/flashcards.service';
import { FlashcardIdempotencyService } from '../flashcards/flashcard-idempotency.service';
import {
  Flashcard,
  FlashcardSchema,
} from '../flashcards/schemas/flashcard.schema';
import {
  FlashcardOperation,
  FlashcardOperationSchema,
} from '../flashcards/schemas/flashcard-operation.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { SrsCalculatorService } from '../flashcards/services/srs-calculator.service';
import type { AiContextService } from '../flashcards/services/ai-context.service';
import { MutationTimeline } from '../operations/mutation-timeline';
import { languageResponse } from '../common/target-language';
import type { FlashcardMutation } from './flashcards.repositories';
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
  unicodeCardInput,
} from './flashcards-contract.test-support';

describe('synthetic Mongo flashcard contract oracle', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet, connection: Connection;
  let cards: Model<Flashcard>,
    operations: Model<FlashcardOperation>,
    users: Model<User>,
    service: FlashcardsService,
    receipts: FlashcardIdempotencyService;
  let contextCalls = 0;
  let contextClockAdvance = 0;
  const corpus: Record<string, unknown> = {
    source: 'synthetic-mongo-flashcards-v1',
  };
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    cards = connection.model('Flashcard', FlashcardSchema);
    operations = connection.model(
      'FlashcardOperation',
      FlashcardOperationSchema,
    );
    users = connection.model('User', UserSchema);
    await Promise.all([cards.init(), operations.init(), users.init()]);
    jest.useFakeTimers({
      now: CARD_NOW,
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
          dataTimelineId: CARD_TIMELINE,
          legacyReceipts: false,
        }),
      transaction: (
        _domain: string,
        work: (session: ClientSession) => Promise<unknown>,
      ) => connection.transaction(work),
      assertTransaction: (session: ClientSession) => {
        if (!session.inTransaction()) throw Error('Transaction required');
      },
      assertReceipt: (
        receipt: Parameters<MutationTimeline['assertReceipt']>[0],
        scope: Parameters<MutationTimeline['assertReceipt']>[1],
      ) => MutationTimeline.prototype.assertReceipt(receipt, scope),
    };
    service = new FlashcardsService(
      cards,
      users,
      new SrsCalculatorService(),
      {
        generateContext: (
          word: string,
          translation: string,
          language: string,
        ) => {
          contextCalls++;
          if (contextClockAdvance)
            jest.setSystemTime(
              new Date(CARD_NOW.getTime() + contextClockAdvance),
            );
          return syntheticContext(word, translation, language);
        },
      } as unknown as AiContextService,
      timeline as unknown as MutationTimeline,
    );
    receipts = new FlashcardIdempotencyService(
      connection,
      operations,
      cards,
      timeline as unknown as MutationTimeline,
    );
    await users.create(
      [CARD_OWNER, CARD_OTHER].map((_id, index) => ({
        _id: new Types.ObjectId(_id),
        name: 'Synthetic card owner',
        email: `card-${index}@example.invalid`,
        passwordHash: randomBytes(32).toString('hex'),
      })),
    );
    await cards.create(
      [CARD_SEED, CARD_OTHER_SEED].map((_id, index) => ({
        _id: new Types.ObjectId(_id),
        userId: index ? CARD_OTHER : CARD_OWNER,
        targetWord: 'seed',
        turkishTranslation: 'translation',
        targetLanguage: 'English',
        nextReviewDate: CARD_NOW,
        history: [],
        aiContext: { sentences: ['old'], mnemonic: 'old' },
      })),
    );
  });
  afterAll(async () => {
    jest.useRealTimers();
    const exportMode = process.env.APPLICATION_PG_EXPORT_FLASHCARD_PARITY;
    if (exportMode === 'true' || exportMode === 'r1') {
      const directory = resolve(
        __dirname,
        '../../../.release-validation',
        exportMode === 'r1' ? 'migration-m3-b3-r1' : 'migration-m3-b3',
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        resolve(directory, 'mongo-parity.json'),
        JSON.stringify(corpus, null, 2) + '\n',
      );
    }
    await connection?.close();
    await replica?.stop();
  });
  const mutate = async (owner: string, c: FlashcardMutation, key?: string) => {
    let input: Record<string, unknown>,
      work: (session: ClientSession) => Promise<unknown>;
    if (c.type === 'create-flashcard') {
      const b = c.input;
      input = { ...b, userId: owner };
      work = (session) =>
        service.create(
          owner,
          b.targetWord,
          b.turkishTranslation,
          b.targetLanguage,
          b.nativeLanguage as string | undefined,
          b.nativeTranslation as string | undefined,
          b.exampleSentence as string | undefined,
          b.note as string | undefined,
          session,
        );
    } else if (c.type === 'update-flashcard') {
      const b = c.input;
      input = { ...b, id: c.id };
      work = (session) =>
        service.update(
          c.id,
          b.targetWord,
          b.turkishTranslation,
          b.targetLanguage,
          b.nativeLanguage,
          b.nativeTranslation,
          b.exampleSentence,
          b.note,
          owner,
          session,
        );
    } else if (c.type === 'review-flashcard') {
      input = { id: c.id, score: c.score };
      work = (session) => service.review(c.id, c.score, owner, session);
    } else {
      input = { id: c.id };
      work = (session) => service.delete(c.id, owner, session);
    }
    const value = await receipts.execute(owner, key, c.type, input, work);
    const raw = JSON.parse(JSON.stringify(value)) as unknown;
    return c.type === 'delete-flashcard' ? raw : languageResponse(raw);
  };
  it('exports exact mutation, replay, SRS, ownership and tombstone results', async () => {
    corpus.contract = normalizeFlashcardContract(
      await flashcardContract({
        mutate,
        all: (owner, language) => service.getAll(owner, language),
        due: (owner, language) => service.getDueCards(owner, language),
      }),
    );
    corpus.contextCalls = contextCalls;
    expect(contextCalls).toBe(4);
    const raw = await operations.findOne({ operationId: 'create1' }).lean();
    expect(raw).not.toBeNull();
    corpus.createHash = raw!.requestHash;
  });
  it('records scalar no-op save timestamps at a later clock value', async () => {
    const command = {
      type: 'update-flashcard',
      id: CARD_OTHER_SEED,
      input: {},
    } as const;
    const first = await mutate(CARD_OTHER, command, 'noop.first');
    jest.setSystemTime(new Date(CARD_NOW.getTime() + 1000));
    const second = await mutate(CARD_OTHER, command, 'noop.second');
    corpus.noop = [first, second];
  });
  it('records hydrated legacy omission/null and due-query membership without repairing', async () => {
    const raw = [
      {
        _id: new Types.ObjectId('333333333333333333333333'),
        userId: new Types.ObjectId(CARD_OTHER),
        targetWord: 'nullable history',
        turkishTranslation: 'translation',
        targetLanguage: 'en',
        nextReviewDate: new Date('2024-02-03T04:05:06.789Z'),
        history: [
          null,
          {
            _id: new Types.ObjectId('444444444444444444444444'),
            date: null,
            score: null,
          },
        ],
      },
      {
        _id: new Types.ObjectId('111111111111111111111111'),
        userId: new Types.ObjectId(CARD_OTHER),
        targetWord: 'missing defaults',
        turkishTranslation: 'translation',
      },
      {
        _id: new Types.ObjectId('222222222222222222222222'),
        userId: new Types.ObjectId(CARD_OTHER),
        targetWord: 'explicit null',
        turkishTranslation: 'translation',
        targetLanguage: null,
        interval: null,
        easinessFactor: null,
        nextReviewDate: null,
        reviewCount: null,
        history: null,
        aiContext: ['legacy', 'loose'],
        note: null,
        __v: null,
        createdAt: null,
        updatedAt: null,
      },
    ];
    await cards.collection.insertMany(raw);
    corpus.legacyRows = JSON.parse(JSON.stringify(raw)) as unknown;
    corpus.legacyAll = JSON.parse(
      JSON.stringify(await service.getAll(CARD_OTHER, 'en')),
    ) as unknown;
    corpus.legacyDue = JSON.parse(
      JSON.stringify(await service.getDueCards(CARD_OTHER, 'en')),
    ) as unknown;
    expect((corpus.legacyAll as unknown[]).length).toBe(3); // excludes explicit null language
    expect((corpus.legacyDue as unknown[]).length).toBe(2); // excludes missing/null dates
  });
  it('records actual DTO Unicode length boundaries and source persistence', async () => {
    expect(
      validateSync(plainToInstance(CreateFlashcardDto, unicodeCardInput)),
    ).toEqual([]);
    expect(
      validateSync(
        plainToInstance(CreateFlashcardDto, {
          ...unicodeCardInput,
          targetWord: unicodeCardInput.targetWord + 'x',
        }),
      ),
    ).not.toEqual([]);
    corpus.unicode = normalizeFlashcardContract(
      await mutate(
        CARD_OWNER,
        { type: 'create-flashcard', input: unicodeCardInput },
        'unicode',
      ),
    );
  });
  it('rejects create-on-existing legacy save when required language is absent', async () => {
    await expect(
      mutate(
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
    ).rejects.toMatchObject({ name: 'ValidationError' });
    corpus.legacyCreateRejected = true;
    expect(
      await operations.findOne({ operationId: 'legacy.create' }),
    ).toBeNull();
    const stored = await cards.collection.findOne({
      _id: new Types.ObjectId('111111111111111111111111'),
    });
    expect(Object.hasOwn(stored!, 'targetLanguage')).toBe(false);
  });
  it('exports legacy scalar-save defaults, history identities and hydration-time date evidence', async () => {
    const base = {
      userId: new Types.ObjectId(CARD_OTHER),
      turkishTranslation: 'translation',
      targetLanguage: 'English',
    };
    const rows = [
      {
        ...base,
        _id: new Types.ObjectId('555555555555555555555555'),
        targetWord: 'r1 defaults',
        nextReviewDate: new Date(CARD_NOW),
      },
      {
        ...base,
        _id: new Types.ObjectId('666666666666666666666666'),
        targetWord: 'r1 nested identity',
        interval: 0,
        easinessFactor: 2.5,
        nextReviewDate: new Date(CARD_NOW),
        reviewCount: 0,
        history: [{ date: new Date(CARD_NOW), score: 4 }],
        __v: 7,
        createdAt: new Date(CARD_NOW),
        updatedAt: new Date(CARD_NOW),
      },
      {
        ...base,
        _id: new Types.ObjectId('777777777777777777777777'),
        targetWord: 'r1 hydration date',
        history: [],
        __v: 0,
        createdAt: new Date(CARD_NOW),
        updatedAt: new Date(CARD_NOW),
      },
      {
        ...base,
        _id: new Types.ObjectId('888888888888888888888888'),
        targetWord: 'r1 absent history version',
        __v: 7,
      },
      {
        ...base,
        _id: new Types.ObjectId('999999999999999999999999'),
        targetWord: 'r1 existing history absent version',
        history: [],
      },
      {
        ...base,
        _id: new Types.ObjectId('eeeeeeeeeeeeeeeeeeeeeeee'),
        targetWord: 'r1 noop defaults',
      },
      {
        ...base,
        _id: new Types.ObjectId('ffffffffffffffffffffffff'),
        targetWord: 'r1 unchanged scalar defaults',
        aiContext: await syntheticContext(
          'r1 unchanged scalar defaults',
          'translation',
          'en',
        ),
        __v: 4,
        createdAt: new Date(CARD_NOW),
        updatedAt: new Date(CARD_NOW),
      },
    ];
    const cases: unknown[] = [];
    await cards.collection.insertMany(rows);
    try {
      for (const [index, raw] of rows.entries()) {
        jest.setSystemTime(new Date(CARD_NOW));
        // Clock substitution only: retain the actual schema hydration/save code.
        const schema = cards.schema as unknown as {
          path: (name: string) => {
            getDefault: (scope: unknown, init?: boolean) => unknown;
          };
        };
        const clock = jest
          .spyOn(schema.path('nextReviewDate'), 'getDefault')
          .mockReturnValue(new Date(CARD_NOW));
        contextClockAdvance = index === 2 || index === 6 ? 60000 : 0;
        try {
          const input = index >= 5 ? {} : { note: 'r1 changed' };
          const response = await mutate(
            CARD_OTHER,
            {
              type: 'update-flashcard',
              id: raw._id.toHexString(),
              input,
            },
            'r1.' + index,
          );
          const stored = await cards.collection.findOne({ _id: raw._id });
          cases.push({
            raw: JSON.parse(JSON.stringify(raw)) as unknown,
            input,
            expected: normalizeFlashcardContract({ response, stored }),
          });
        } finally {
          clock.mockRestore();
        }
      }
    } finally {
      contextClockAdvance = 0;
      jest.setSystemTime(new Date(CARD_NOW));
    }
    corpus.r1Saves = cases;
  });
});
