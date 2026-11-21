import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createConnection, Types, type Connection, type Model } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Lesson, LessonSchema } from '../lessons/schemas/lesson.schema';
import { UsersService } from '../users/users.service';
import { LessonsService } from '../lessons/lessons.service';
import { LessonsController } from '../lessons/lessons.controller';
import { serializeUser } from '../users/user-response';
import type { MutationTimeline } from '../operations/mutation-timeline';
import { hash } from 'bcrypt';
import {
  createHttpHarness,
  observeHttp,
  httpCases,
  HTTP_OWNER,
  HTTP_OTHER,
  HTTP_PASSWORD,
} from './users-lessons-http.test-support';

// Real disposable Mongo source oracle. Export ONLY the fixtures constructed here.
const json = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value)) as unknown;
const stamp = new Date('2025-01-02T03:04:05.006Z');
const id = (n: number) =>
  n === 1 ? 'abcdefabcdefabcdefabcdef' : n.toString(16).padStart(24, '0');
describe('synthetic Mongo Users/Lessons source contract oracle', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet, connection: Connection;
  let users: Model<User>, lessons: Model<Lesson>, service: UsersService;
  let catalog: LessonsController;
  const corpus: {
    source: string;
    users: unknown[];
    lessons: unknown[];
    lists: unknown[];
    profile?: unknown;
    coercions?: unknown[];
    profileCases?: unknown[];
    httpUsers?: unknown[];
    httpLessons?: unknown[];
    http?: unknown[];
  } = {
    source: 'synthetic-disposable-mongo-users-lessons-v1',
    users: [],
    lessons: [],
    lists: [],
  };
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    users = connection.model<User>('User', UserSchema);
    lessons = connection.model<Lesson>('Lesson', LessonSchema);
    await Promise.all([users.init(), lessons.init()]);
    // Substitute admission only; service queries/sessions/transactions are real.
    // This contract test makes no global timeline-fencing claim.
    const timeline = {
      transaction: (
        _domain: string,
        work: Parameters<Connection['transaction']>[0],
      ) => connection.transaction(work),
    };
    service = new UsersService(users, timeline as unknown as MutationTimeline);
    catalog = new LessonsController(new LessonsService(lessons));
  });
  afterAll(async () => {
    if (process.env.APPLICATION_PG_EXPORT_SYNTHETIC_PARITY === 'true') {
      const directory = resolve(
        __dirname,
        '../../../.release-validation/migration-m3-b1-r1',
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

  it('records hydrated user profiles, absence/null, ID casting and opaque hashes', async () => {
    const common = {
      name: 'Synthetic Profile',
      passwordHash: randomBytes(24).toString('hex'),
      isGuest: false,
      level: 'Advanced',
      totalXp: 200,
      progressEpoch: 3,
      progressWriteRevision: 7,
      streak: 4,
      targetLanguage: ' English ',
      xpPerLanguage: { English: 50, en: 150 },
      levelPerLanguage: { en: 'Beginner' },
      __v: 5,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const cases: Record<string, unknown>[] = [
      {
        ...common,
        _id: new Types.ObjectId(id(1)),
        email: 'Case@example.invalid',
      },
      {
        _id: new Types.ObjectId(id(2)),
        name: 'Synthetic Missing',
        email: 'missing@example.invalid',
        passwordHash: randomBytes(24).toString('hex'),
      },
      {
        ...common,
        _id: new Types.ObjectId(id(3)),
        email: 'null@example.invalid',
        isGuest: null,
        level: null,
        progressEpoch: null,
        progressWriteRevision: null,
        streak: null,
        targetLanguage: null,
        xpPerLanguage: null,
        levelPerLanguage: null,
        __v: null,
        createdAt: null,
        updatedAt: null,
      },
      {
        ...common,
        _id: new Types.ObjectId(id(4)),
        email: 'guest@guest.lingua.local',
        isGuest: true,
        passwordHash: randomBytes(24).toString('hex'),
      },
      {
        ...common,
        _id: new Types.ObjectId(id(5)),
        email: "x' OR 1=1--@example.invalid",
        name: 'Synthetic \\ NUL\0 😀',
        targetLanguage: 'old-unknown-language',
        passwordHash: randomBytes(24).toString('hex') + '\\\0opaque',
      },
      {
        ...common,
        _id: new Types.ObjectId(id(6)),
        email: 'bad-xp@example.invalid',
        totalXp: null,
      },
    ];
    for (const raw of cases) {
      await users.collection.insertOne(raw);
      const loaded = await service.findById(String(raw._id));
      expect(loaded).not.toBeNull();
      expect(
        (await service.findById(String(raw._id).toUpperCase()))?._id.toString(),
      ).toBe(String(raw._id));
      expect(
        (await service.findByEmail(raw.email as string))?._id.toString(),
      ).toBe(String(raw._id));
      expect(loaded!.passwordHash === raw.passwordHash).toBe(true);
      let expected: unknown, errorStatus: number | undefined;
      try {
        expected = json(serializeUser(loaded!));
      } catch (error) {
        errorStatus = (error as { getStatus(): number }).getStatus();
      }
      corpus.users.push({ raw: json(raw), expected, errorStatus });
    }
    expect(await service.findByEmail('case@example.invalid')).toBeNull();
    expect(await service.findById(id(999))).toBeNull();
    await expect(service.findById('invalid')).rejects.toMatchObject({
      name: 'CastError',
    });
    expect(corpus.users).toHaveLength(6);
  });

  it('records lean lesson detail and actual language/filter/sort results', async () => {
    const base = {
      targetLanguage: 'en',
      title: 'Synthetic lesson',
      description: 'Synthetic description',
      category: 'Grammar',
      difficulty: 'Easy',
      level: 'Beginner',
      order: 1,
      duration: 5,
      xpReward: 25,
      questions: [
        {
          _id: new Types.ObjectId(id(500)),
          id: 'q\\\0😀',
          question: 'Synthetic \\ question\0',
          options: ['a', 'b'],
          correctAnswer: 'a',
          type: 'choice',
        },
      ],
      __v: 0,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const cases: Record<string, unknown>[] = [
      { ...base, _id: new Types.ObjectId(id(100)), id: 'b1_en_1' },
      {
        ...base,
        _id: new Types.ObjectId(id(101)),
        id: '01',
        targetLanguage: ' English ',
        order: 2,
      },
      {
        ...base,
        _id: new Types.ObjectId(id(102)),
        id: '1garbage',
        targetLanguage: 'İngilizce',
        level: 'Elementary',
      },
      {
        ...base,
        _id: new Types.ObjectId(id(103)),
        id: "x' OR 1=1--",
        targetLanguage: ' German ',
        level: 'Pre-Intermediate',
      },
      {
        ...base,
        _id: new Types.ObjectId(id(104)),
        id: 'logical\\\0id',
        targetLanguage: 'ar',
        level: 'Advanced',
        order: -1,
      },
      {
        ...base,
        _id: new Types.ObjectId(id(105)),
        id: 'b1_null',
        targetLanguage: 'fr',
        level: null,
        order: null,
        questions: null,
      },
      {
        ...base,
        _id: new Types.ObjectId(id(106)),
        id: 'b1_zero',
        targetLanguage: 'es',
        level: 'Unknown',
        order: 0,
      },
    ];
    const missing: Record<string, unknown> = {
      ...base,
      _id: new Types.ObjectId(id(107)),
      id: 'b1_missing',
    };
    for (const field of [
      'level',
      'order',
      'questions',
      'createdAt',
      'updatedAt',
      '__v',
    ])
      delete missing[field];
    cases.push(missing);
    for (const raw of cases) {
      await lessons.collection.insertOne(raw);
      corpus.lessons.push({
        raw: json(raw),
        expected: json(await catalog.findOne(raw.id as string)),
      });
    }
    const filters: { targetLanguage?: string; level?: string }[] = [
      {},
      { targetLanguage: 'en' },
      { targetLanguage: 'English' },
      { targetLanguage: 'de' },
      { targetLanguage: 'fr' },
      { targetLanguage: 'en', level: 'Elementary' },
      { level: 'Unknown' },
      { level: '' },
      { level: "' OR 1=1--" },
    ];
    for (const args of filters)
      corpus.lists.push({
        args,
        expected: json(await catalog.findAll(args.targetLanguage, args.level)),
      });
    await expect(catalog.findOne('1')).rejects.toMatchObject({ status: 404 });
    await expect(catalog.findAll('invalid')).rejects.toMatchObject({
      status: 400,
    });
    expect(corpus.lessons).toHaveLength(8);
  });

  it('records profile ownership, no-op timestamps and duplicate classification', async () => {
    const user = await service.findById(id(1));
    const before = (user!.toObject() as Record<string, unknown>).updatedAt;
    const changed = await service.updateProfile(
      id(1),
      'Synthetic Updated',
      'German',
    );
    const after = (changed!.toObject() as Record<string, unknown>).updatedAt;
    const noop = await service.updateProfile(id(1), 'Synthetic Updated', 'de');
    corpus.profile = {
      expected: json(serializeUser(changed!)),
      noOpChangesTimestamp:
        (
          (noop!.toObject() as Record<string, unknown>).updatedAt as Date
        ).getTime() !== (after as Date).getTime(),
      updatedAtChanged:
        (before as Date).getTime() !== (after as Date).getTime(),
    };
    expect((await service.findById(id(2)))!.name).toBe('Synthetic Missing');
    await expect(
      service.create(
        'Synthetic Duplicate',
        'Case@example.invalid',
        'synthetic-duplicate',
      ),
    ).rejects.toMatchObject({ code: 11000 });
    const created = await service.create(
      'Synthetic Created',
      'created@example.invalid',
      'synthetic-created',
    );
    expect(created._id.toString()).toMatch(/^[0-9a-f]{24}$/);
    expect(serializeUser(created).level).toBe('Beginner');
  });
  it('keeps source schema validation for new operator content and required user fields', async () => {
    await expect(
      new users({
        name: '',
        email: 'synthetic-invalid@example.invalid',
        passwordHash: randomBytes(24).toString('hex'),
      }).validate(),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(
      new lessons({
        id: 'synthetic-invalid-lesson',
        targetLanguage: 'en',
        title: 'Synthetic',
        description: 'Synthetic',
        category: 'Grammar',
        difficulty: 'Easy',
        level: 'Beginner',
        order: 1,
        duration: 5,
        xpReward: 25,
        questions: [{ id: 'missing-required-content' }],
      }).validate(),
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });
  it('records persistence coercions without treating them as safe HTTP inputs', async () => {
    corpus.coercions = [];
    for (const [label, input] of [
      ['null', null],
      ['undefined', undefined],
      ['number', 7],
      ['boolean', true],
      ['array', [id(1)]],
      ['object', { _id: id(1) }],
      ['empty', ''],
    ] as const) {
      let observed: unknown;
      try {
        const found = await service.findById(input as unknown as string);
        observed = found
          ? { kind: 'found', id: found._id.toString() }
          : { kind: 'null' };
      } catch (error) {
        observed = { kind: 'error', name: (error as Error).name };
      }
      corpus.coercions.push({ label, input, observed });
    }
    expect(corpus.coercions).toHaveLength(7);
  });
  it('records actual default writeback on legacy profile saves, including empty patches', async () => {
    corpus.profileCases = [];
    for (const [index, patch] of [
      {},
      { targetLanguage: 'en' },
      { name: 'Synthetic Legacy Updated' },
    ].entries()) {
      const raw = {
        _id: new Types.ObjectId(id(20 + index)),
        name: 'Synthetic Legacy',
        email: `legacy-r1-${index}@example.invalid`,
        passwordHash: randomBytes(24).toString('hex'),
      };
      await users.collection.insertOne(raw);
      const result = await service.updateProfile(
        raw._id.toString(),
        patch.name,
        patch.targetLanguage,
      );
      const after = await users.collection.findOne({ _id: raw._id });
      const hydrated = result!.toObject({ flattenMaps: true }) as Record<
        string,
        unknown
      >;
      corpus.profileCases.push({
        raw: json(raw),
        patch,
        expected: json(serializeUser(result!)),
        afterFields: Object.keys(after!).sort(),
        hasUpdatedAt: Object.hasOwn(after!, 'updatedAt'),
        hydrated: Object.fromEntries(
          [
            'isGuest',
            'level',
            'totalXp',
            'progressEpoch',
            'progressWriteRevision',
            'streak',
            'targetLanguage',
            'xpPerLanguage',
            'levelPerLanguage',
          ].map((field) => [field, hydrated[field]]),
        ),
      });
    }
    expect(corpus.profileCases).toHaveLength(3);
  });
  it('observes actual HTTP controllers, DTOs, JWT strategy and response bodies on Mongo', async () => {
    const passwordHash = await hash(HTTP_PASSWORD, 10);
    corpus.httpUsers = [];
    corpus.httpLessons = [];
    corpus.http = [];
    for (const [_id, email] of [
      [HTTP_OWNER, 'http-owner@example.invalid'],
      [HTTP_OTHER, 'http-other@example.invalid'],
    ]) {
      const fixtureUser = {
        _id: new Types.ObjectId(_id),
        name: 'Synthetic HTTP',
        email,
        passwordHash,
        createdAt: stamp,
        updatedAt: stamp,
      };
      await users.create(fixtureUser);
      corpus.httpUsers.push(
        json(await users.collection.findOne({ _id: new Types.ObjectId(_id) })),
      );
    }
    const fixtureLesson = {
      _id: new Types.ObjectId('333333333333333333333333'),
      id: 'r1_http',
      targetLanguage: 'es',
      title: 'Synthetic HTTP lesson',
      description: 'Synthetic',
      category: 'Grammar',
      difficulty: 'Easy',
      level: 'R1',
      order: 1,
      duration: 5,
      xpReward: 25,
      questions: [],
      createdAt: stamp,
      updatedAt: stamp,
    };
    await lessons.create(fixtureLesson);
    corpus.httpLessons.push(
      json(
        await lessons.collection.findOne({
          _id: new Types.ObjectId('333333333333333333333333'),
        }),
      ),
    );
    const harness = await createHttpHarness(
      service,
      new LessonsService(lessons),
    );
    try {
      for (const item of httpCases)
        corpus.http.push({ item, expected: await observeHttp(harness, item) });
    } finally {
      await harness.app.close();
    }
    expect(corpus.http).toHaveLength(httpCases.length);
  });
});
