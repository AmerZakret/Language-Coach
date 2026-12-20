import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Connection, mongo } from 'mongoose';
import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import request from 'supertest';
import { applyControlRequest } from '../src/tooling/timeline-control';
import type { User } from '../src/users/schemas/user.schema';
import type { Lesson } from '../src/lessons/schemas/lesson.schema';
import type { Progress } from '../src/progress/schemas/progress.schema';
import { seedLearningFixture } from './learning-fixture';
import type { LearningService } from '../src/learning/learning.service';
import { allLessons } from '../src/lessons/data';

const attemptBody = (response: { body: unknown }) =>
  response.body as Awaited<ReturnType<LearningService['start']>>;
const courseBody = (response: { body: unknown }) =>
  response.body as Awaited<ReturnType<LearningService['catalog']>>;

describe('application e2e (disposable infrastructure only)', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet | undefined;
  let root: string | undefined;
  let app: NestExpressApplication | undefined;
  let connection: Connection;
  let uri: string;
  let fetch: jest.SpyInstance;
  let mongoConnect: jest.SpyInstance | undefined;

  beforeAll(async () => {
    // Import no application module until both disposable resources exist.
    // Initialization failure cannot fall back to developer configuration.
    replica = await MongoMemoryReplSet.create({
      replSet: { count: 1, args: ['--setParameter', 'enableTestCommands=1'] },
    });
    uri = replica.getUri('phase9a_e2e');
    root = await mkdtemp(join(tmpdir(), 'language-9a-e2e-'));
    const environment: NodeJS.ProcessEnv = {};
    for (const name of [
      'PATH',
      'SystemRoot',
      'TEMP',
      'TMP',
      'HOME',
      'USERPROFILE',
    ])
      if (process.env[name]) environment[name] = process.env[name];
    Object.assign(environment, {
      NODE_ENV: 'test',
      DATA_TIMELINE_ID: '11111111-1111-4111-8111-111111111111',
      DATA_WRITE_MODE: 'OPEN',
      MONGODB_URI: uri,
      JWT_SECRET: randomBytes(48).toString('base64'),
      AI_ENABLED: 'false',
      PRONUNCIATION_ENABLED: 'false',
      CORS_ORIGINS: 'https://app.example.invalid',
      UPLOAD_ROOT: root,
    });
    jest.replaceProperty(process, 'env', environment);

    const expected = new mongo.MongoClient(uri).options;
    const connect = mongo.MongoClient.prototype.connect;
    mongoConnect = jest
      .spyOn(mongo.MongoClient.prototype, 'connect')
      .mockImplementation(function (this: mongo.MongoClient) {
        const options = this.options;
        if (
          options.srvHost ||
          options.dbName !== expected.dbName ||
          options.replicaSet !== expected.replicaSet ||
          JSON.stringify(options.hosts.map(String).sort()) !==
            JSON.stringify(expected.hosts.map(String).sort())
        )
          throw new Error('E2E isolation rejected a non-fixture Mongo target.');
        return connect.call(this);
      });
    fetch = jest.spyOn(global, 'fetch').mockImplementation(() => {
      throw new Error('External providers are forbidden in e2e tests.');
    });

    // Force dotenv off BEFORE evaluating AppModule's decorator. Supplying an
    // environment alone is insufficient: ConfigModule otherwise reads .env.
    const forRoot = ConfigModule.forRoot.bind(ConfigModule);
    jest
      .spyOn(ConfigModule, 'forRoot')
      .mockImplementation((options) =>
        forRoot({ ...options, ignoreEnvFile: true }),
      );
    const { AppModule } =
      require('../src/app.module') as typeof import('../src/app.module');
    const { HttpSecurity } =
      require('../src/security/http-security') as typeof import('../src/security/http-security');
    const { TrafficLifecycle } =
      require('../src/operations/traffic-lifecycle.service') as typeof import('../src/operations/traffic-lifecycle.service');
    const { ReadinessService } =
      require('../src/operations/readiness.service') as typeof import('../src/operations/readiness.service');
    const { configureCommunityUploadServing } =
      require('../src/community/community-upload-serving') as typeof import('../src/community/community-upload-serving');

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    app.useLogger(false);
    const security = app.get(HttpSecurity);
    security.install(app);
    app.get(TrafficLifecycle).attach(app);
    security.installBodyParsers(app);
    configureCommunityUploadServing(app);
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
    await Promise.all(
      connection.modelNames().map((name) => connection.model(name).init()),
    );
    // Explicit disposable test setup, never an application bootstrap hook.
    const timeline = environment.DATA_TIMELINE_ID!;
    const initialized = await applyControlRequest(
      connection,
      {
        action: 'initialize',
        eventId: randomUUID(),
        targetTimelineId: timeline,
        operatorReference: 'disposable-e2e',
      },
      { expectedTimelineId: timeline, writeMode: 'CLOSED' },
    );
    await applyControlRequest(
      connection,
      {
        action: 'open',
        eventId: randomUUID(),
        targetTimelineId: timeline,
        operatorReference: 'disposable-e2e',
        expectedTimelineId: timeline,
        expectedState: 'CLOSED',
        expectedVersion: initialized.controlVersion,
      },
      { expectedTimelineId: timeline, writeMode: 'OPEN' },
    );
    await app.get(ReadinessService).refresh();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      // Memory-server's shutdown clients are not application connections.
      mongoConnect?.mockRestore();
      try {
        await replica?.stop();
      } finally {
        jest.restoreAllMocks();
        if (root) {
          const child = relative(resolve(tmpdir()), resolve(root));
          if (!child.startsWith('language-9a-e2e-') || child.includes(sep))
            throw new Error('Unsafe e2e fixture cleanup path.');
          await rm(root, { recursive: true, force: true });
        }
      }
    }
  });

  it('uses only generated infrastructure and synthetic environment, with dotenv disabled', () => {
    const config = app!.get(ConfigService);
    expect(config.get('MONGODB_URI')).toBe(uri);
    expect(config.get('UPLOAD_ROOT')).toBe(root);
    expect(config.get('NODE_ENV')).toBe('test');
    expect(config.get('AI_ENABLED')).toBe(false);
    expect(config.get('PRONUNCIATION_ENABLED')).toBe(false);
    expect(config.get('GEMINI_API_KEY')).toBe('');
    expect(config.get('PRONUNCIATION_SERVICE_TOKEN')).toBe('');
    expect(ConfigModule.forRoot).toHaveBeenCalled();
    expect(connection.getClient().options.dbName).toBe('phase9a_e2e');
  });

  it('rejects non-fixture database targets before any connection attempt', () => {
    const foreign = new mongo.MongoClient(
      'mongodb://db.example.invalid/forbidden',
    );
    const otherLocal = new mongo.MongoClient(
      'mongodb://127.0.0.1:1/phase9a_e2e',
    );
    const srv = new mongo.MongoClient(
      'mongodb+srv://db.example.invalid/forbidden',
    );
    const wrongDatabase = new mongo.MongoClient(
      replica!.getUri('not_the_fixture'),
    );
    expect(() => foreign.connect()).toThrow('E2E isolation rejected');
    expect(() => otherLocal.connect()).toThrow('E2E isolation rejected');
    expect(() => srv.connect()).toThrow('E2E isolation rejected');
    expect(() => wrongDatabase.connect()).toThrow('E2E isolation rejected');
  });

  it('serves the application and independent liveness/readiness endpoints', async () => {
    await request(app!.getHttpServer()).get('/').expect(200, 'Hello World!');
    await request(app!.getHttpServer())
      .get('/health/live')
      .expect(200, { status: 'ok' });
    await request(app!.getHttpServer()).get('/health/ready').expect(200);
  });

  it('bounds the patched driver against a stalled harmless MongoDB command', async () => {
    const limit = app!
      .get(ConfigService)
      .getOrThrow<number>('READINESS_TIMEOUT_MS');
    const options = connection.getClient().options;
    expect(options).toMatchObject({
      socketTimeoutMS: limit,
      connectTimeoutMS: limit,
      waitQueueTimeoutMS: limit,
      serverSelectionTimeoutMS: limit,
    });
    const admin = connection.db!.admin();
    await admin.command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
      data: {
        failCommands: ['ping'],
        blockConnection: true,
        blockTimeMS: limit + 4000,
      },
    });
    const started = performance.now();
    try {
      await expect(admin.command({ ping: 1 })).rejects.toBeInstanceOf(
        mongo.MongoNetworkTimeoutError,
      );
      expect(performance.now() - started).toBeLessThan(limit + 3000);
    } finally {
      await admin.command({ configureFailPoint: 'failCommand', mode: 'off' });
    }
    await expect(admin.command({ ping: 1 })).resolves.toMatchObject({ ok: 1 });
  });

  it('filters the catalog and rejects mismatched or malformed completions before recording XP', async () => {
    const users = connection.model<User>('User');
    const [owner, other] = await users.create(
      ['language-owner', 'language-other'].map((name) => ({
        name,
        email: name + '@example.test',
        passwordHash: randomBytes(32).toString('hex'),
      })),
    );
    const testLesson = {
      title: 'Fixture lesson',
      description: 'Fixture',
      category: 'Grammar',
      level: 'Beginner',
      difficulty: 'Easy',
      xpReward: 10,
      order: 1,
      duration: 5,
    };
    await connection.model<Lesson>('Lesson').create([
      { ...testLesson, id: 'sample-en', targetLanguage: 'en' },
      { ...testLesson, id: 'sample-de', targetLanguage: 'de' },
    ]);
    const server = app!.getHttpServer();
    const token = app!.get(JwtService).sign({ sub: owner._id.toString() });
    const catalog = await request(server)
      .get('/lessons?targetLanguage=en')
      .expect(200);
    expect(catalog.body).toEqual([
      expect.objectContaining({ id: 'sample-en', targetLanguage: 'en' }),
    ]);
    await request(server).get('/lessons/sample-en%2Ffolder').expect(404);
    const complete = (
      targetLanguage: unknown,
      lessonId: unknown = 'sample-de',
    ) =>
      request(server)
        .post('/progress/' + other._id.toString() + '/complete-lesson')
        .auth(token, { type: 'bearer' })
        .send({ lessonId, score: 90, progressEpoch: 0, targetLanguage });
    await complete('en')
      .expect(400)
      .expect(({ body }) => {
        expect(body).toMatchObject({ code: 'LESSON_LANGUAGE_MISMATCH' });
      });
    await complete({ invalid: 'de' }).expect(400);
    await complete('de', { invalid: 'sample-de' }).expect(400);
    expect(await connection.model<Progress>('Progress').countDocuments()).toBe(
      0,
    );
    for (const xpEarned of [10, 0]) {
      const completed = await complete('de').expect(201);
      expect(completed.body).toMatchObject({
        data: { userId: owner._id.toString(), targetLanguage: 'de', xpEarned },
      });
    }
    await request(server)
      .get('/progress/' + owner._id.toString() + '?targetLanguage=en')
      .auth(token, { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ stats: { totalXp: 0 } });
      });
    expect(await users.findById(other._id).lean()).toMatchObject({
      totalXp: 0,
    });
  });

  it('grades managed attempts in Mongo without leaking assessment keys or duplicating rewards', async () => {
    const course = await seedLearningFixture(connection);
    const [learner, other] = await connection.model<User>('User').create(
      ['learning-owner', 'learning-other'].map((name) => ({
        name,
        email: name + '@example.test',
        passwordHash: randomUUID(),
      })),
    );
    const jwt = app!.get(JwtService);
    const token = jwt.sign(
      { sub: learner._id.toString() },
      { jwtid: randomUUID() },
    );
    const otherToken = jwt.sign(
      { sub: other._id.toString() },
      { jwtid: randomUUID() },
    );
    const server = app!.getHttpServer();
    const root = '/progress/learning';
    const path = root + '/courses/' + course._id;
    const headers = {
      'X-Client-Protocol': '2',
      'X-Data-Timeline': process.env.DATA_TIMELINE_ID!,
    };
    const post = (url: string, body: object = {}, bearer = token) =>
      request(server)
        .post(url)
        .set(headers)
        .auth(bearer, { type: 'bearer' })
        .send(body);
    const get = (url: string) =>
      request(server).get(url).auth(token, { type: 'bearer' });
    const base = { unitId: 'first-conversations' };
    const lesson = { ...base, kind: 'lesson', lessonId: 'morning-greetings' };
    const start = async (body: object, bearer = token) =>
      attemptBody(await post(path + '/attempts', body, bearer).expect(201));
    const answer = (
      id: string,
      exerciseId: string,
      choice: number,
      bearer = token,
    ) =>
      post(
        root + '/attempts/' + id + '/answer',
        { exerciseId, choice, kind: 'single_choice', revision: 1 },
        bearer,
      );
    const finish = (id: string, bearer = token) =>
      post(root + '/attempts/' + id + '/finish', {}, bearer);
    async function answerAll(
      id: string,
      correct: number,
      bearer = token,
      from = 1,
    ) {
      for (let index = from; index <= 10; index++) {
        const view = await answer(
          id,
          'ex-' + index,
          index <= correct ? 0 : 1,
          bearer,
        ).expect(201);
        if (index === 10) expect(attemptBody(view).answered).toBe(10);
      }
    }
    const legacy = await request(server)
      .get('/lessons?targetLanguage=en')
      .expect(200);
    expect(
      (legacy.body as { id: string }[]).some(
        (row) => row.id === 'morning-greetings',
      ),
    ).toBe(false);
    await request(server).get('/lessons/morning-greetings').expect(404);
    await request(server)
      .get(root + '/courses?targetLanguage=en')
      .expect(401);
    const catalog = await get(root + '/courses?targetLanguage=en').expect(200);
    expect(courseBody(catalog)[0]).toMatchObject({
      enrolled: false,
      units: [{ available: false }, { available: false }],
    });
    expect(JSON.stringify(catalog.body)).not.toMatch(
      /correctAnswer|correctChoice|exercises/u,
    );
    await connection
      .model('LearningCourse')
      .updateOne(
        { _id: course._id },
        { $set: { 'title.authorNote': 'private fixture note' } },
      );
    const currentCatalog = async () =>
      courseBody(await get(root + '/courses?targetLanguage=en').expect(200))[0];
    expect((await currentCatalog()).title).not.toHaveProperty('authorNote');
    await post(path + '/attempts', lesson).expect(403);
    await post(path + '/enroll').expect(201);
    await post(path + '/attempts', { ...base, kind: 'checkpoint' }).expect(409);
    await post(path + '/attempts', {
      unitId: 'friendly-goodbyes',
      kind: 'skip',
    }).expect(409);
    await post(path + '/attempts', { ...lesson, score: 100 }).expect(400);
    await post('/progress/' + learner._id.toString() + '/complete-lesson', {
      lessonId: 'morning-greetings',
      score: 100,
      targetLanguage: 'en',
      progressEpoch: 0,
    }).expect(409);

    const failed = await start(lesson);
    expect(failed.current).toMatchObject({
      id: 'ex-1',
      revision: 1,
      kind: 'single_choice',
    });
    expect(failed.current).not.toHaveProperty('correctChoice');
    await answer(failed.id, 'ex-1', 0, otherToken).expect(404);
    await finish(failed.id).expect(409);
    const duplicate = await Promise.all([
      answer(failed.id, 'ex-1', 0),
      answer(failed.id, 'ex-1', 0),
    ]);
    expect(duplicate.map((value) => attemptBody(value).answered)).toEqual([
      1, 1,
    ]);
    expect((await currentCatalog()).units[0].lessons[0]).toMatchObject({
      inProgress: true,
      progress: { answered: 1, total: 10 },
    });
    await answer(failed.id, 'ex-1', 1).expect(409);
    expect((await start(lesson)).id).toBe(failed.id);
    await answerAll(failed.id, 6, token, 2);
    const failedResult = attemptBody(await finish(failed.id).expect(201));
    expect(failedResult.result).toMatchObject({
      passed: false,
      basisPoints: 6000,
      xpEarned: 0,
    });
    expect(
      failedResult.review.some((mistake) => mistake.correctChoice === 0),
    ).toBe(true);
    const passed = await start({ ...lesson, retryOf: failed.id });
    expect((await start({ ...lesson, retryOf: failed.id })).id).toBe(passed.id);
    await answerAll(passed.id, 7);
    const interrupted = jest
      .spyOn(connection.model('LearningAttempt').prototype, 'save')
      .mockRejectedValueOnce(
        new Error('fixture interruption before attempt commit'),
      );
    try {
      await finish(passed.id).expect(500);
    } finally {
      interrupted.mockRestore();
    }
    expect(
      await connection
        .model<Progress>('Progress')
        .countDocuments({ userId: learner._id }),
    ).toBe(0);
    expect(
      await connection.model<User>('User').findById(learner._id).lean(),
    ).toMatchObject({ totalXp: 0 });
    const finished = await Promise.all([finish(passed.id), finish(passed.id)]);
    for (const value of finished)
      expect(attemptBody(value).result).toMatchObject({
        passed: true,
        basisPoints: 7000,
        xpEarned: 10,
      });
    expect(
      await connection.model<User>('User').findById(learner._id).lean(),
    ).toMatchObject({ totalXp: 10 });
    const lower = await start({ ...lesson, retryOf: passed.id });
    await answerAll(lower.id, 4);
    await finish(lower.id).expect(201);
    expect(
      await connection
        .model<Progress>('Progress')
        .findOne({
          userId: learner._id,
          lessonId: 'morning-greetings',
        })
        .lean(),
    ).toMatchObject({ score: 70 });

    const checkpoint = await start({ ...base, kind: 'checkpoint' });
    const assessmentAnswer = await answer(checkpoint.id, 'ex-1', 0).expect(201);
    expect(JSON.stringify(assessmentAnswer.body)).not.toMatch(
      /correctChoice|correctAnswer|selected/u,
    );
    expect((await currentCatalog()).units[0].checkpoint.progress).toEqual({
      answered: 1,
      total: 10,
    });
    await answerAll(checkpoint.id, 7, token, 2);
    expect(
      attemptBody(await finish(checkpoint.id).expect(201)).result?.passed,
    ).toBe(false);
    const checkpointRetry = await start({
      ...base,
      kind: 'checkpoint',
      retryOf: checkpoint.id,
    });
    await answerAll(checkpointRetry.id, 8);
    expect(
      attemptBody(await finish(checkpointRetry.id).expect(201)).result,
    ).toMatchObject({ basisPoints: 8000, passed: true, xpEarned: 0 });
    const final = await start({ unitId: 'friendly-goodbyes', kind: 'skip' });
    expect((await currentCatalog()).units[1].skip?.progress).toEqual({
      answered: 0,
      total: 10,
    });
    await answerAll(final.id, 8);
    await finish(final.id).expect(201);
    expect(
      courseBody(await get(root + '/courses?targetLanguage=en').expect(200))[0],
    ).toMatchObject({
      passed: true,
      units: [
        { passedVia: 'checkpoint', completedCount: 1 },
        { passedVia: 'skip', completedCount: 0 },
      ],
    });
    expect((await get(path + '/history').expect(200)).body).toHaveLength(6);
    expect(
      await connection
        .model<Progress>('Progress')
        .countDocuments({ userId: learner._id }),
    ).toBe(1);

    await post(path + '/enroll', {}, otherToken).expect(201);
    const skip = await start({ ...base, kind: 'skip' }, otherToken);
    await answerAll(skip.id, 3, otherToken);
    expect(
      attemptBody(await finish(skip.id, otherToken).expect(201)).result?.passed,
    ).toBe(false);
    await post(
      path + '/attempts',
      { unitId: 'friendly-goodbyes', kind: 'skip' },
      otherToken,
    ).expect(409);
    const pending = await start(lesson, otherToken);
    const otherCatalog = async () =>
      courseBody(
        await request(server)
          .get(root + '/courses?targetLanguage=en')
          .auth(otherToken, { type: 'bearer' })
          .expect(200),
      )[0];
    expect((await otherCatalog()).units[0].lessons[0].progress).toEqual({
      answered: 0,
      total: 10,
    });
    await connection
      .model('Lesson')
      .updateOne({ id: 'morning-greetings' }, { $inc: { contentRevision: 1 } });
    expect((await otherCatalog()).units[0].lessons[0]).toMatchObject({
      inProgress: false,
      progress: null,
    });
    await answer(pending.id, 'ex-1', 0, otherToken)
      .expect(409)
      .expect((response) => {
        expect(response.body as { code: string }).toMatchObject({
          code: 'LEARNING_REVISION_CHANGED',
        });
      });
    expect((await start(lesson, otherToken)).id).not.toBe(pending.id);
    await request(server)
      .delete('/progress/' + learner._id.toString())
      .set(headers)
      .set('X-Idempotency-Key', randomUUID())
      .auth(token, { type: 'bearer' })
      .send({ expectedEpoch: 0 })
      .expect(200);
    await finish(passed.id).expect(404);
    expect(
      courseBody(await get(root + '/courses?targetLanguage=en').expect(200))[0],
    ).toMatchObject({
      passed: false,
      enrolled: true,
      units: [{ completedCount: 0 }, { available: false }],
    });
  });

  it('serves repository curriculum in legacy units without changing existing lesson details or progress', async () => {
    const lessons = connection.model<Lesson>('Lesson');
    const users = connection.model<User>('User');
    const progress = connection.model<Progress>('Progress');
    const original = allLessons.find((lesson) => lesson.id === 'en_b_1')!;
    const owner = await users.create({
      name: 'Synthetic legacy learner',
      email: 'curriculum-fixture@example.invalid',
      passwordHash: randomUUID(),
      totalXp: 25,
    });
    const server = app!.getHttpServer();
    const jwt = app!
      .get(JwtService)
      .sign({ sub: owner._id.toString() }, { jwtid: randomUUID() });
    await lessons.create(original);
    const historical = await progress.create({
      userId: owner._id,
      lessonId: original.id,
      targetLanguage: 'en',
      score: 55,
      status: 'completed',
      awardedXp: 25,
    });
    const seed = allLessons.map((lesson) => ({
      updateOne: {
        filter: { id: lesson.id },
        update: { $setOnInsert: lesson },
        upsert: true,
        timestamps: false,
      },
    }));
    for (let run = 0; run < 2; run++) {
      const inserted = await lessons.bulkWrite(seed);
      expect(inserted.upsertedCount).toBe(
        run === 0 ? allLessons.length - 1 : 0,
      );
      expect(inserted.modifiedCount).toBe(0);
    }
    const catalog = await request(server)
      .get('/lessons?targetLanguage=en')
      .expect(200);
    const rows = catalog.body as { id: string; curriculum?: unknown }[];
    expect(rows.filter((row) => row.curriculum)).toHaveLength(30);
    expect(rows.find((row) => row.id === 'en_e_1')?.curriculum).toMatchObject({
      courseId: 'legacy-english',
      unitId: 'legacy-en-elementary',
      checkpoint: 'unavailable',
      skipTest: 'unavailable',
    });
    expect(
      rows.find((row) => row.id === 'sample-en')?.curriculum,
    ).toBeUndefined();
    const detail = await request(server).get('/lessons/en_b_1').expect(200);
    expect(detail.body as object).toMatchObject({
      id: original.id,
      questions: original.questions,
    });
    const profile = await request(server)
      .get('/progress/' + owner._id.toString() + '?targetLanguage=en')
      .auth(jwt, { type: 'bearer' })
      .expect(200);
    expect(profile.body as object).toMatchObject({
      completedLessons: [{ lessonId: original.id, score: 55, awardedXp: 25 }],
    });
    expect(await progress.findById(historical._id).lean()).toMatchObject({
      score: 55,
      awardedXp: 25,
    });
    const managed = await request(server)
      .get('/progress/learning/courses?targetLanguage=en')
      .auth(jwt, { type: 'bearer' })
      .expect(200);
    expect(courseBody(managed).map((course) => course.id)).toEqual([
      'conversation-foundations',
    ]);
  });

  it('rejects new generation and pronunciation without calling any provider', async () => {
    const inserted = await connection.db!.collection('users').insertOne({
      name: 'E2E fixture',
      email: 'e2e@example.invalid',
      passwordHash: randomBytes(32).toString('hex'),
      isGuest: false,
      totalXp: 0,
    });
    const token = app!
      .get(JwtService)
      .sign({ sub: inserted.insertedId.toString() });
    await request(app!.getHttpServer())
      .post('/ai-coach/chat')
      .auth(token, { type: 'bearer' })
      .set('X-Idempotency-Key', randomUUID())
      .send({ message: 'fixture', language: 'en', targetLanguage: 'en' })
      .expect(503)
      .expect((response) =>
        expect(response.body.code).toBe('FEATURE_DISABLED'),
      );
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await connection.db!.collection('chatmessages').countDocuments(),
    ).toBe(0);
    await request(app!.getHttpServer())
      .post('/pronunciation/assess')
      .auth(token, { type: 'bearer' })
      .field('targetText', 'fixture')
      .field('targetLanguage', 'en')
      .attach('audio', Buffer.from('fixture'), 'fixture.wav')
      .expect(503)
      .expect((response) =>
        expect(response.body.code).toBe('FEATURE_DISABLED'),
      );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('pages equal timestamps without duplicates and denies revoked sessions', async () => {
    const users = connection.db!.collection('users');
    const owner = (
      await users.insertOne({
        name: 'Feed fixture',
        email: 'feed@example.invalid',
        passwordHash: randomUUID(),
      })
    ).insertedId.toHexString();
    const jwt = app!.get(JwtService);
    const bearer = jwt.sign({ sub: owner }, { jwtid: randomUUID() });
    const independent = jwt.sign({ sub: owner }, { jwtid: randomUUID() });
    const postCollection = connection.db!.collection('communityposts');
    const now = new Date();
    await postCollection.insertMany(
      Array.from({ length: 61 }, (_, index) => ({
        userId: owner,
        userName: 'Feed fixture',
        learningLanguage: 'fr',
        text: String(index),
        createdAt: now,
        updatedAt: now,
        likes: [],
        likesCount: 0,
      })),
    );
    const server = app!.getHttpServer();
    const feed = (cursor: string, credential: string) =>
      request(server)
        .get('/community/posts')
        .query({ cursor, limit: 50, language: 'fr' })
        .auth(credential, { type: 'bearer' });
    const first = (await feed('start', bearer).expect(200)).body as {
      items: { _id: string }[];
      nextCursor: string;
    };
    await request(server)
      .get('/community/posts?cursor=start&language=fr&language=en')
      .auth(bearer, { type: 'bearer' })
      .expect(400);
    const second = (await feed(first.nextCursor, bearer).expect(200)).body as {
      items: { _id: string }[];
    };
    expect(first.items).toHaveLength(50);
    expect(second.items).toHaveLength(11);
    expect(
      new Set([...first.items, ...second.items].map((row) => row._id)).size,
    ).toBe(61);
    await request(server)
      .get('/beta/moderation/reports')
      .auth(bearer, { type: 'bearer' })
      .expect(403);
    await request(server)
      .post('/auth/logout')
      .auth(bearer, { type: 'bearer' })
      .expect(200);
    await feed('start', bearer).expect(401);
    await feed('start', independent).expect(200);
  });

  it('deduplicates private reports and separates moderator and privacy operator privileges', async () => {
    const db = connection.db!;
    const choice = randomUUID();
    const members = db.collection('users');
    const jwt = app!.get(JwtService);
    const server = app!.getHttpServer();
    const owner = (
      await members.insertOne({
        email: 'case-owner@example.invalid',
        name: 'Test author',
        passwordHash: await hash(choice, 4),
        isGuest: false,
      })
    ).insertedId;
    const reporter = (
      await members.insertOne({
        email: 'case-reporter@example.invalid',
        name: 'Test reporter',
      })
    ).insertedId;
    const moderator = (
      await members.insertOne({
        email: 'case-moderator@example.invalid',
        betaRoles: ['moderator'],
      })
    ).insertedId;
    const operator = (
      await members.insertOne({
        email: 'case-privacy@example.invalid',
        betaRoles: ['privacyOperator'],
      })
    ).insertedId;
    const sign = (id: mongo.ObjectId) => ({
      type: 'bearer' as const,
      bearer: jwt.sign({ sub: id.toHexString() }),
    });
    const authorAuth = sign(owner),
      reportAuth = sign(reporter),
      moderatorAuth = sign(moderator),
      privacyAuth = sign(operator);
    const post = (
      await db.collection('communityposts').insertOne({
        userId: owner.toHexString(),
        userName: 'Test author',
        learningLanguage: 'ar',
        text: 'Synthetic report content',
        likes: [],
        likesCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    ).insertedId;
    const id = post.toHexString();
    const report = () =>
      request(server)
        .post('/beta/reports')
        .auth(reportAuth.bearer, reportAuth)
        .send({ kind: 'post', target: id, reason: 'spam' })
        .expect(202);
    await report();
    await report();
    const reportQueue = '/beta/moderation/reports';
    await request(server)
      .get(reportQueue)
      .auth(privacyAuth.bearer, privacyAuth)
      .expect(403);
    const result = (
      await request(server)
        .get(reportQueue)
        .auth(moderatorAuth.bearer, moderatorAuth)
        .expect(200)
    ).body as {
      items: { id: string; evidence: string; reporter?: string }[];
    };
    expect(result.items).toHaveLength(1);
    expect(result.items[0].evidence).toBe('Synthetic report content');
    expect(result.items[0]).not.toHaveProperty('reporter');
    for (let i = 0; i < 2; i++) {
      await request(server)
        .post('/beta/reports')
        .auth(reportAuth.bearer, reportAuth)
        .send({ kind: 'author', target: id, reason: 'harassment' })
        .expect(202);
    }
    expect(
      await db.collection('betarecords').countDocuments({
        kind: 'author',
        targetOwner: owner.toHexString(),
        status: 'pending',
      }),
    ).toBe(1);
    const hide = () =>
      request(server)
        .post(`${reportQueue}/${result.items[0].id}`)
        .auth(moderatorAuth.bearer, moderatorAuth)
        .send({ action: 'hide' })
        .expect(200);
    await hide();
    await hide();
    const feed = (
      await request(server)
        .get('/community/posts')
        .query({ cursor: 'start', language: 'ar' })
        .auth(reportAuth.bearer, reportAuth)
        .expect(200)
    ).body as { items: unknown[] };
    expect(feed.items).toHaveLength(0);
    await request(server)
      .post('/auth/deletion')
      .auth(authorAuth.bearer, authorAuth)
      .send({ password: choice })
      .expect(202);
    await request(server)
      .post('/auth/deletion')
      .auth(authorAuth.bearer, authorAuth)
      .send({ confirmGuestRemoval: true })
      .expect(403);
    const guest = (await request(server).post('/auth/guest').expect(201))
      .body as { access_token: string; user: { id: string } };
    for (let i = 0; i < 2; i++) {
      await request(server)
        .post('/auth/deletion')
        .auth(guest.access_token, { type: 'bearer' })
        .send({ confirmGuestRemoval: true })
        .expect(202);
    }
    await request(server)
      .post('/beta/privacy/deletions/' + guest.user.id)
      .auth(privacyAuth.bearer, privacyAuth)
      .expect(200);
    await request(server)
      .get('/users/me')
      .auth(guest.access_token, { type: 'bearer' })
      .expect(401);
    const deletion = `/beta/privacy/deletions/${owner.toHexString()}`;
    await request(server)
      .post(deletion)
      .auth(moderatorAuth.bearer, moderatorAuth)
      .expect(403);
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(server)
        .post(deletion)
        .auth(privacyAuth.bearer, privacyAuth)
        .expect(200, {
          status: 'application_data_removed',
          physicalDisposition: 'operator_review_pending',
        });
    }
    await request(server)
      .get('/users/me')
      .auth(authorAuth.bearer, authorAuth)
      .expect(401);
    expect(
      await db.collection('communityposts').findOne({ _id: post }),
    ).toBeNull();
  });
});
