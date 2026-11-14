import { randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import { AuthService } from '../auth/auth.service';
import { hash } from 'bcrypt';
import request from 'supertest';
import type { Server } from 'node:http';
import {
  createCoordinationFixture,
  M4B_OWNER,
  M4B_OTHER,
  M4B_TIMELINE,
} from './coordination-test-support';
import { createInactiveContractProviders } from './inactive-contract-providers';
import { inactiveContractHttp } from './inactive-contract-http.test-support';
import { createIsolatedReadAdapters } from './isolated-read-adapters';
import { isolatedReadRepositoryScope } from './repository-scope';
import { CommitBoundaryProxy } from './coordination-fault.test-support';
import { createResumeFixture } from './resume-test-support';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';

jest.setTimeout(60000);
describe('M6-C inactive authority-bound read-only snapshots and actual password auth', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    h: Awaited<ReturnType<typeof inactiveContractHttp>>;
  let key: string,
    jwt: JwtService,
    authorization: string,
    passwordInput: string;
  const pin = () => ({
    confirmation: 'synthetic-m4h-tests' as const,
    dataTimelineId: M4B_TIMELINE,
    generation: '1',
  });
  const headers = () => ({
    Authorization: authorization,
    'x-client-protocol': '2',
    'x-data-timeline': M4B_TIMELINE,
  });
  const http = () => request(h.app.getHttpServer() as Server);
  beforeEach(async () => {
    f = await createCoordinationFixture();
    key = randomBytes(64).toString('base64');
    jwt = new JwtService({
      secret: key,
      signOptions: { expiresIn: '1h', algorithm: 'HS256' },
    });
    authorization = ['Bearer', jwt.sign({ sub: M4B_OWNER })].join(' ');
    passwordInput = randomBytes(24).toString('base64');
    await f.appRoot.query(
      'UPDATE lc_app.users SET password_hash=$1 WHERE id=$2',
      [await hash(passwordInput, 4), M4B_OWNER],
    );
    h = await inactiveContractHttp(
      createInactiveContractProviders(
        f.database(),
        f.reader,
        key,
        pin(),
        'm4b',
        f.database('operator'),
      ),
      key,
    );
  });
  afterEach(async () => {
    await h?.app.close();
    await f?.dispose();
  });
  test('actual AuthService bcrypt/password lookup/JWT/serializer flow preserves seven-day contract', async () => {
    expect(h.module.get(AuthService)).toBeInstanceOf(AuthService);
    const r = await http()
      .post('/auth/login')
      .send({ email: 'one@example.invalid', password: passwordInput })
      .expect(201);
    const body = r.body as {
      access_token: string;
      user: { id: string; passwordHash?: string };
    };
    const claims = jwt.verify<{ sub: string; exp: number; iat: number }>(
      body.access_token,
    );
    expect(claims.sub).toBe(M4B_OWNER);
    expect(claims.exp - claims.iat).toBe(604800);
    expect(body.user.id).toBe(M4B_OWNER);
    expect(body.user).not.toHaveProperty('passwordHash');
    await http()
      .get('/users/me')
      .set('Authorization', ['Bearer', body.access_token].join(' '))
      .expect(200);
  });
  test('wrong password, exact-case email and guest accounts cannot log in; allocation stays disabled', async () => {
    await http()
      .post('/auth/login')
      .send({
        email: 'one@example.invalid',
        password: randomBytes(24).toString('hex'),
      })
      .expect(401);
    await http()
      .post('/auth/login')
      .send({ email: 'ONE@example.invalid', password: passwordInput })
      .expect(401);
    await f.appRoot.query('UPDATE lc_app.users SET is_guest=true WHERE id=$1', [
      M4B_OWNER,
    ]);
    await http()
      .post('/auth/login')
      .send({ email: 'one@example.invalid', password: passwordInput })
      .expect(401);
    await http().post('/auth/guest').expect(503);
    await http()
      .post('/auth/register')
      .send({
        name: 'No allocation',
        email: 'new@example.invalid',
        password: passwordInput,
      })
      .expect(503);
    await expect(
      h.module.get(UsersService).findByEmail('one@example.invalid'),
    ).rejects.toMatchObject({ status: 401 });
  });
  test('SELF-REVIEW: password authentication follows actual Nest case/trailing-slash routing', async () => {
    await http()
      .post('/AUTH/LOGIN/')
      .send({ email: 'one@example.invalid', password: passwordInput })
      .expect(201);
  });
  test('authority loss after successful password verification suppresses the signed response', async () => {
    const signing = jest.spyOn(h.module.get(JwtService), 'sign');
    // The actual service uses synchronous sign, so close at the next authority check.
    const snapshot = f.reader.snapshot.bind(
      f.reader,
    ) as typeof f.reader.snapshot;
    let observations = 0;
    const observed = jest
      .spyOn(f.reader, 'snapshot')
      .mockImplementation(async () => {
        if (++observations === 3) await f.reader.close();
        return snapshot();
      });
    try {
      const r = await http()
        .post('/auth/login')
        .send({ email: 'one@example.invalid', password: passwordInput })
        .expect(503);
      expect(signing).toHaveBeenCalledTimes(1);
      expect(r.body).not.toHaveProperty('access_token');
    } finally {
      observed.mockRestore();
      signing.mockRestore();
    }
  });
  test('omitted or foreign-store metadata capability cannot silently enable reads', async () => {
    await expect(
      createIsolatedReadAdapters(f.database(), f.reader, key, pin()).lessons(),
    ).rejects.toMatchObject({ category: 'DISABLED' });
    const foreign = await createCoordinationFixture();
    try {
      await expect(
        createIsolatedReadAdapters(
          f.database(),
          f.reader,
          key,
          pin(),
          'm4b',
          foreign.database('operator'),
        ).lessons(),
      ).rejects.toMatchObject({ category: 'IDENTITY' });
    } finally {
      await foreign.dispose();
    }
  });
  test('progress snapshot is coherent, owned by JWT and preserves existing result shape', async () => {
    await http()
      .post('/progress/ignored/complete-lesson')
      .set(headers())
      .send({ lessonId: 'fixture-en-one', score: 91, progressEpoch: 0 })
      .expect(201);
    const r = await http()
      .get(`/progress/${M4B_OTHER}?targetLanguage=English`)
      .set(headers())
      .expect(200);
    expect(r.body).toMatchObject({
      userId: M4B_OWNER,
      progressEpoch: 0,
      stats: { totalXp: 10, completedLessonsCount: 1 },
      level: 'Beginner',
    });
  });
  test('real LessonsController serves public detail/list and existing not-found response', async () => {
    const list = await http()
      .get('/lessons?targetLanguage=English')
      .expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body).not.toHaveProperty('questions');
    await http().get('/lessons/fixture-en-one').expect(200);
    expect(
      (await http().get('/lessons/absent').expect(404)).body,
    ).toMatchObject({ message: 'Lesson not found' });
    await http().get('/lessons?targetLanguage=unsupported').expect(400);
  });
  test('actual feed reads memberships/author refresh from the same snapshot', async () => {
    await http()
      .post('/community/posts')
      .set(headers())
      .set('x-idempotency-key', 'feed:one')
      .send({ learningLanguage: 'English', text: 'Feed' })
      .expect(201);
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: 'Current author' })
      .expect(200);
    const r = await http()
      .get('/community/posts?language=en&page=1&limit=5')
      .set(headers())
      .expect(200);
    expect(r.body).toMatchObject({
      total: 1,
      hasMore: false,
      items: [
        { userId: M4B_OWNER, userName: 'Current author', likedByMe: false },
      ],
    });
    await http().get('/community/posts?page=0').set(headers()).expect(400);
  });
  test('real Flashcards/AiCoach controllers read only actor records; inference refuses and supported missing-card deletion returns 404', async () => {
    const fixture = createIsolatedServiceAdapters(
      f.database(),
      f.reader,
      key,
      pin(),
    );
    const other = ['Bearer', jwt.sign({ sub: M4B_OTHER })].join(' ');
    await fixture.flashcard(
      authorization,
      {
        type: 'create-flashcard',
        input: {
          targetWord: 'word',
          turkishTranslation: 'kelime',
          targetLanguage: 'en',
        },
      },
      'card:one',
    );
    await fixture.flashcard(
      other,
      {
        type: 'create-flashcard',
        input: {
          targetWord: 'other',
          turkishTranslation: 'diğer',
          targetLanguage: 'en',
        },
      },
      'card:other',
    );
    await fixture.sendMessage(
      authorization,
      { message: 'mine', language: 'en' },
      'chat:one',
    );
    await fixture.sendMessage(
      other,
      { message: 'other', language: 'en' },
      'chat:other',
    );
    expect(
      (await http().get('/flashcards/all').set(headers()).expect(200)).body,
    ).toHaveLength(1);
    expect(
      (await http().get('/flashcards/due').set(headers()).expect(200)).body,
    ).toHaveLength(1);
    const messages = (
      await http().get('/ai-coach/history').set(headers()).expect(200)
    ).body as { message: string }[];
    expect(messages.map((m) => m.message)).toContain('mine');
    expect(messages.map((m) => m.message)).not.toContain('other');
    await http()
      .delete('/ai-coach/clear')
      .set(headers())
      .set('x-idempotency-key', 'chat:clear')
      .expect(200);
    expect(
      (await http().get('/ai-coach/history').set(headers()).expect(200)).body,
    ).toEqual([]);
    await http()
      .post('/ai-coach/chat')
      .set(headers())
      .send({ message: 'No inference', language: 'en' })
      .expect(503);
    const missingCard = await http()
      .delete('/flashcards/777777777777777777777777')
      .set(headers())
      .set('x-idempotency-key', 'unsupported')
      .expect(404);
    expect(missingCard.body).toMatchObject({
      error: 'Not Found',
      message: 'Flashcard not found',
    });
    expect(
      (await http().get('/flashcards/all').set(headers()).expect(200)).body,
    ).toHaveLength(1);
  });
  test('RR snapshot remains stable across another client reset and rejects actual SQL writes', async () => {
    const { transactions: t } = isolatedReadRepositoryScope(
      f.database(),
      'm4b',
      'synthetic-m6c-read-only',
    );
    await t.run(
      async (tx) => {
        const first = await t.query<{ total_xp: string }>(
          tx,
          'SELECT total_xp FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        );
        await f.appRoot.query(
          'UPDATE lc_app.users SET total_xp=99 WHERE id=$1',
          [M4B_OWNER],
        );
        expect(
          (
            await t.query(tx, 'SELECT total_xp FROM lc_app.users WHERE id=$1', [
              M4B_OWNER,
            ])
          ).rows,
        ).toEqual(first.rows);
      },
      { isolation: 'REPEATABLE READ', readOnly: true },
    );
    await expect(
      t.run((tx) => t.query(tx, "UPDATE lc_app.users SET name='unfenced'"), {
        isolation: 'REPEATABLE READ',
        readOnly: true,
      }),
    ).rejects.toMatchObject({ category: 'PERMISSION' });
    await expect(t.run(() => Promise.resolve())).rejects.toMatchObject({
      category: 'TRANSACTION_USAGE',
    });
    await expect(
      t.run(() => Promise.resolve(), {
        isolation: 'REPEATABLE READ',
        readOnly: true,
        snapshotId: "00000001-00000001-1'; SELECT 1; --",
      }),
    ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
  });
  test('CLOSE while a read COMMIT waits suppresses stale data and releases read resources', async () => {
    const proxy = new CommitBoundaryProxy(
        'app-postgres',
        'pause-before-commit',
      ),
      port = await proxy.listen();
    const db = f.database('runtime', port),
      reads = createIsolatedReadAdapters(
        db,
        f.reader,
        key,
        pin(),
        'm4b',
        f.database('operator'),
      );
    try {
      proxy.arm();
      const pending = reads.lessons();
      const checked = expect(pending).rejects.toMatchObject({
        category: 'DISABLED',
      });
      await proxy.reached;
      await f.coordinator.close(await f.plan());
      proxy.resume();
      await checked;
      expect(db.metrics()).toMatchObject({ waiting: 0, leased: 0 });
    } finally {
      proxy.resume();
      await proxy.close();
    }
  });
  test('unknown read COMMIT acknowledgement never produces a successful response', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      const reads = createIsolatedReadAdapters(
        f.database('runtime', port),
        f.reader,
        key,
        pin(),
        'm4b',
        f.database('operator'),
      );
      proxy.arm();
      await expect(reads.lessons()).rejects.toMatchObject({
        category: 'UNKNOWN_COMMIT',
      });
      expect(
        await createIsolatedReadAdapters(
          f.database(),
          f.reader,
          key,
          pin(),
          'm4b',
          f.database('operator'),
        ).lessons(),
      ).toHaveLength(1);
    } finally {
      await proxy.close();
    }
  });
  test('authority outage and incorrect store/generation reject public and private reads', async () => {
    await expect(
      createIsolatedReadAdapters(
        f.database(),
        f.reader,
        key,
        {
          ...pin(),
          generation: '2',
        },
        'm4b',
        f.database('operator'),
      ).lessons(),
    ).rejects.toMatchObject({ category: 'DISABLED' });
    const other = await createCoordinationFixture();
    try {
      await expect(
        createIsolatedReadAdapters(
          other.database(),
          f.reader,
          key,
          pin(),
          'm4b',
          other.database('operator'),
        ).lessons(),
      ).rejects.toMatchObject({ category: 'DISABLED' });
    } finally {
      await other.dispose();
    }
    await f.reader.close();
    await http().get('/lessons').expect(503);
    await http()
      .post('/auth/login')
      .send({ email: 'one@example.invalid', password: passwordInput })
      .expect(503);
  });
  test('same-lineage OPEN requires matching durable adoption for read admission', async () => {
    const resumed = await createResumeFixture();
    try {
      const reads = createIsolatedReadAdapters(
        resumed.database(),
        resumed.reader,
        key,
        pin(),
        'm4c-resume',
        resumed.database('operator'),
      );
      await expect(reads.lessons()).rejects.toMatchObject({
        category: 'DISABLED',
      });
      await resumed.resume.open(await resumed.resume.plan());
      expect(await reads.lessons()).toHaveLength(1);
    } finally {
      await resumed.dispose();
    }
  });
  test('SELF-REVIEW: a control tuple without its matching immutable event cannot admit public reads', async () => {
    await f.appRoot.query(
      'UPDATE lc_app.application_timeline_control SET control_version=control_version+1',
    );
    await http().get('/lessons').expect(503);
  });
});
