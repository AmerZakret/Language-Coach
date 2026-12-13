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
