import { randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import { ProgressService } from '../progress/progress.service';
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
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { FlashcardIdempotencyService } from '../flashcards/flashcard-idempotency.service';

jest.setTimeout(60000);
describe('M6-B actual Nest controller/DTO/Passport/service tokens to fenced PG', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>;
  let h: Awaited<ReturnType<typeof inactiveContractHttp>>;
  let key: string, jwt: JwtService, token: string;
  const pin = () => ({
    confirmation: 'synthetic-m4h-tests' as const,
    dataTimelineId: M4B_TIMELINE,
    generation: '1',
  });
  const headers = () => ({
    Authorization: token,
    'x-client-protocol': '2',
    'x-data-timeline': M4B_TIMELINE,
  });
  const http = () => request(h.app.getHttpServer() as Server);
  const bearer = (value: string) => ['Bearer', value].join(' ');
  const body = (r: { body: unknown }) => r.body as Record<string, unknown>;
  beforeEach(async () => {
    f = await createCoordinationFixture();
    key = randomBytes(64).toString('base64');
    jwt = new JwtService({
      secret: key,
      signOptions: { algorithm: 'HS256', expiresIn: '1h' },
    });
    token = bearer(jwt.sign({ sub: M4B_OWNER }));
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
  test('real UsersController and UsersService token preserve public serializer and DTO restrictions', async () => {
    const me = await http()
      .get('/users/me')
      .set('Authorization', token)
      .expect(200);
    expect(me.body).toMatchObject({
      id: M4B_OWNER,
      name: 'One',
      targetLanguage: 'en',
    });
    expect(me.body).not.toHaveProperty('passwordHash');
    const p = await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: 'İpek 😀', targetLanguage: 'German' })
      .expect(200);
    expect(p.body).toMatchObject({
      id: M4B_OWNER,
      name: 'İpek 😀',
      targetLanguage: 'de',
    });
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: '😀'.repeat(100) })
      .expect(200);
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: '😀'.repeat(101) })
      .expect(400);
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: 'X', userId: M4B_OTHER })
      .expect(400);
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: null })
      .expect(400);
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OTHER],
        )
      ).rows[0].name,
    ).toBe('Two');
  });
  test('M6-D real card review/delete HTTP, foreign owner denial and permanent keyed tombstone', async () => {
    const commands = createIsolatedServiceAdapters(
      f.database(),
      f.reader,
      key,
      pin(),
    );
    const card = (await commands.flashcard(
      token,
      {
        type: 'create-flashcard',
        input: {
          targetWord: 'word',
          turkishTranslation: 'kelime',
          targetLanguage: 'en',
        },
      },
      'card:m6d',
    )) as { _id: string };
    const review = () =>
      http()
        .put(`/flashcards/${card._id}/review`)
        .set(headers())
        .set('x-idempotency-key', 'review:m6d')
        .send({ score: 5 });
    const badKey = await http()
      .put(`/flashcards/${card._id}/review`)
      .set(headers())
      .set('x-idempotency-key', 'invalid key')
      .send({ score: 5 })
      .expect(400);
    expect(badKey.body).toMatchObject({
      error: 'Bad Request',
      message: 'Invalid X-Idempotency-Key',
    });
    expect((await review().expect(200)).body).toMatchObject({ reviewCount: 1 });
    expect((await review().expect(200)).body).toMatchObject({ reviewCount: 1 });
    const denied = await http()
      .delete(`/flashcards/${card._id}`)
      .set({
        ...headers(),
        Authorization: bearer(jwt.sign({ sub: M4B_OTHER })),
      })
      .set('x-idempotency-key', 'foreign')
      .expect(403);
    expect(denied.body).toMatchObject({
      statusCode: 403,
      error: 'Forbidden',
      message: "Access denied: Cannot delete another user's flashcards",
    });
    await http()
      .delete(`/flashcards/${card._id}`)
      .set(headers())
      .set('x-idempotency-key', 'delete:m6d')
      .expect(200);
    expect((await review().expect(200)).body).toEqual({ _id: card._id });
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.flashcard_operations',
        )
      ).rows[0].n,
    ).toBe(3);
  });
  test('M6-D SELF-REVIEW card payload is captured before asynchronous owner admission', async () => {
    const commands = createIsolatedServiceAdapters(
      f.database(),
      f.reader,
      key,
      pin(),
    );
    const card = (await commands.flashcard(
      token,
      {
        type: 'create-flashcard',
        input: {
          targetWord: 'capture',
          turkishTranslation: 'yakala',
          targetLanguage: 'en',
        },
      },
      'capture:create',
    )) as { _id: string };
    const c = createInactiveContractProviders(
      f.database(),
      f.reader,
      key,
      pin(),
      'm4b',
      f.database('operator'),
    );
    const provider = c.providers.find(
      (p) =>
        typeof p === 'object' &&
        'provide' in p &&
        p.provide === FlashcardIdempotencyService,
    ) as {
      useValue: {
        execute(
          id: string,
          key: string,
          type: string,
          input: Record<string, unknown>,
        ): Promise<unknown>;
      };
    };
    const response = new EventEmitter(),
      input = { id: card._id, score: 5 };
    let pending: Promise<unknown> | undefined;
    c.middleware(
      {
        headers: {
          authorization: token,
          'x-client-protocol': '2',
          'x-data-timeline': M4B_TIMELINE,
        },
        method: 'PUT',
        path: '/flashcards/' + card._id + '/review',
      } as unknown as Request,
      response as unknown as Response,
      () => {
        pending = provider.useValue.execute(
          M4B_OWNER,
          'capture:review',
          'review-flashcard',
          input,
        );
        input.score = 0;
      },
    );
    try {
      const result = (await pending) as { history: { score: number }[] };
      expect(result.history.at(-1)?.score).toBe(5);
    } finally {
      response.emit('finish');
    }
  });
  test.each(['drop-after-commit', 'pause-before-commit'] as const)(
    'M6-D card %s: real transaction outcome never escapes CLOSE or fabricates success',
    async (mode) => {
      const commands = createIsolatedServiceAdapters(
        f.database(),
        f.reader,
        key,
        pin(),
      );
      const card = (await commands.flashcard(
        token,
        {
          type: 'create-flashcard',
          input: {
            targetWord: 'race',
            turkishTranslation: 'yarış',
            targetLanguage: 'en',
          },
        },
        'race:create',
      )) as { _id: string };
      const proxy = new CommitBoundaryProxy('app-postgres', mode),
        port = await proxy.listen();
      try {
        await h.app.close();
        h = await inactiveContractHttp(
          createInactiveContractProviders(
            f.database('runtime', port),
            f.reader,
            key,
            pin(),
            'm4b',
            f.database('operator'),
          ),
          key,
        );
        proxy.armOnQuery('INSERT INTO lc_app.flashcard_operations');
        const pending = http()
          .put(`/flashcards/${card._id}/review`)
          .set(headers())
          .set('x-idempotency-key', 'race:review')
          .send({ score: 5 })
          .then((r) => r);
        await proxy.reached;
        if (mode === 'pause-before-commit') {
          const close = f.coordinator.close(await f.plan());
          await waitForDatabase(
            async () =>
              (await f.reader.snapshot()).pending_intent_count === '1',
          );
          // The independently committed intent is now waiting for the held A0.
          proxy.resume();
          const r = await pending;
          expect(r.status).toBe(200);
          await close;
          await http()
            .put(`/flashcards/${card._id}/review`)
            .set(headers())
            .set('x-idempotency-key', 'late')
            .send({ score: 5 })
            .expect(503);
        } else {
          expect((await pending).status).toBe(503);
          expect(
            (
              await f.appRoot.query<{ review_count: string }>(
                'SELECT review_count FROM lc_app.flashcards WHERE id=$1',
                [card._id],
              )
            ).rows[0].review_count,
          ).toBe('1');
          const replay = await http()
            .put(`/flashcards/${card._id}/review`)
            .set(headers())
            .set('x-idempotency-key', 'race:review')
            .send({ score: 5 })
            .expect(200);
          expect(replay.body).toMatchObject({ reviewCount: 1 });
        }
      } finally {
        proxy.resume();
        await proxy.close();
      }
    },
  );
  test('actual progress route ignores foreign URL owner, awards once, resets/replays and recovers original receipt', async () => {
    const complete = () =>
      http()
        .post(`/progress/${M4B_OTHER}/complete-lesson`)
        .set(headers())
        .send({ lessonId: 'fixture-en-one', score: 90, progressEpoch: 0 });
    expect(
      body(await complete().expect(201)).data as Record<string, unknown>,
    ).toMatchObject({
      userId: M4B_OWNER,
      xpEarned: 10,
    });
    expect(
      (body(await complete().expect(201)).data as Record<string, unknown>)
        .xpEarned,
    ).toBe(0);
    const reset = () =>
      http()
        .delete(`/progress/${M4B_OTHER}`)
        .set(headers())
        .set('x-idempotency-key', 'reset:m6b')
        .send({ expectedEpoch: 0 });
    const a = await reset().expect(200),
      b = await reset().expect(200);
    expect(a.body).toEqual(b.body);
    const recovered = await http()
      .get(`/progress/${M4B_OTHER}/reset-receipts/reset:m6b?expectedEpoch=0`)
      .set(headers())
      .expect(200);
    expect(recovered.body).toEqual(a.body);
    expect(
      (await f.appRoot.query('SELECT user_id FROM lc_app.progress_resets'))
        .rows,
    ).toEqual([{ user_id: M4B_OWNER }]);
  });
  test('DTO error codes, not-found and stale/future epoch HTTP responses preserve the production contract', async () => {
    const complete = (body: object) =>
      http()
        .post('/progress/ignored/complete-lesson')
        .set(headers())
        .send(body);
    const missing = await complete({
      lessonId: 'fixture-en-one',
      score: 90,
    }).expect(400);
    expect(body(missing).code).toBe('MISSING_PROGRESS_EPOCH');
    const absent = await complete({
      lessonId: 'absent',
      score: 90,
      progressEpoch: 0,
    }).expect(404);
    expect(body(absent).message).toBe('Lesson with ID absent not found');
    const future = await complete({
      lessonId: 'fixture-en-one',
      score: 90,
      progressEpoch: 1,
    }).expect(409);
    expect(future.body).toMatchObject({
      code: 'FUTURE_PROGRESS_EPOCH',
      message: 'Progress epoch is ahead of the server',
    });
    const recovery = await http()
      .get('/progress/ignored/reset-receipts/absent?expectedEpoch=0')
      .set(headers())
      .expect(404);
    expect(recovery.body).toMatchObject({
      code: 'RESET_NOT_COMMITTED',
      message: 'No committed reset receipt found',
    });
  });
  test('mutation protocol and timeline headers are mandatory, canonical and pinned', async () => {
    const patch = () =>
      http()
        .patch('/users/profile')
        .set('Authorization', token)
        .send({ name: 'refused' });
    expect(body(await patch().expect(426)).code).toBe(
      'CLIENT_PROTOCOL_REQUIRED',
    );
    expect(
      body(await patch().set('x-client-protocol', '2').expect(428)).code,
    ).toBe('SERVER_TIMELINE_REQUIRED');
    expect(
      body(
        await patch()
          .set('x-client-protocol', '2')
          .set('x-data-timeline', 'bad')
          .expect(400),
      ).code,
    ).toBe('INVALID_DATA_TIMELINE');
    expect(
      body(
        await patch()
          .set('x-client-protocol', '2')
          .set('x-data-timeline', '44444444-4444-4444-8444-444444444444')
          .expect(409),
      ).code,
    ).toBe('SERVER_TIMELINE_CHANGED');
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  test.each(['signature', 'expiry', 'algorithm', 'subject', 'deleted'])(
    'real JwtStrategy denies %s before mutation',
    async (kind) => {
      const raw =
        kind === 'signature'
          ? new JwtService({ secret: randomBytes(64).toString('base64') }).sign(
              { sub: M4B_OWNER },
            )
          : kind === 'expiry'
            ? jwt.sign({ sub: M4B_OWNER }, { expiresIn: -1 })
            : kind === 'algorithm'
              ? jwt.sign({ sub: M4B_OWNER }, { algorithm: 'HS384' })
              : jwt.sign({
                  sub: kind === 'subject' ? {} : 'ffffffffffffffffffffffff',
                });
      await http()
        .patch('/users/profile')
        .set({ ...headers(), Authorization: bearer(raw) })
        .send({ name: 'refused' })
        .expect(401);
    },
  );
  test('parallel authenticated requests retain distinct owners without request cache or shared principal', async () => {
    const other = bearer(jwt.sign({ sub: M4B_OTHER }));
    const results = await Promise.all([
      http().patch('/users/profile').set(headers()).send({ name: 'Owner' }),
      http()
        .patch('/users/profile')
        .set({ ...headers(), Authorization: other })
        .send({ name: 'Other' }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(
      (await f.appRoot.query('SELECT id,name FROM lc_app.users ORDER BY id'))
        .rows,
    ).toEqual([
      { id: M4B_OWNER, name: 'Owner' },
      { id: M4B_OTHER, name: 'Other' },
    ]);
  });
  test('services obtained from DI outside the request lifetime cannot use a previous principal', async () => {
    await http().get('/users/me').set('Authorization', token).expect(200);
    await expect(
      h.module.get(UsersService).findById(M4B_OWNER),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      h.module
        .get(ProgressService)
        .completeLesson(M4B_OWNER, 'fixture-en-one', 90, 0),
    ).rejects.toMatchObject({ status: 401 });
  });
  test('unsupported allocation fails closed while snapshot reads use the new read-only contract', async () => {
    await http()
      .post('/auth/login')
      .send({
        email: 'one@example.invalid',
        password: randomBytes(24).toString('base64'),
      })
      .expect(401);
    await http()
      .post('/auth/register')
      .send({
        name: 'New',
        email: 'new@example.invalid',
        password: randomBytes(24).toString('base64'),
      })
      .expect(503);
    await http().post('/auth/guest').expect(503);
    await http()
      .get('/progress/ignored')
      .set('Authorization', token)
      .expect(200);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.users',
        )
      ).rows[0].n,
    ).toBe(2);
  });
  test('CLOSE fences existing modules and reconstructed modules without cached OPEN', async () => {
    await http().get('/users/me').set('Authorization', token).expect(200);
    await f.coordinator.close(await f.plan());
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: 'refused' })
      .expect(503);
    await h.app.close();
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
    await http().get('/users/me').set('Authorization', token).expect(503);
  });
  test('a configured stale generation cannot be refreshed from caller claims', async () => {
    await h.app.close();
    h = await inactiveContractHttp(
      createInactiveContractProviders(
        f.database(),
        f.reader,
        key,
        {
          ...pin(),
          generation: '2',
        },
        'm4b',
        f.database('operator'),
      ),
      key,
    );
    await http()
      .patch('/users/profile')
      .set(headers())
      .send({ name: 'refused' })
      .expect(503);
  });
  test('another application store cannot reuse an authority binding', async () => {
    const other = await createCoordinationFixture();
    try {
      await h.app.close();
      h = await inactiveContractHttp(
        createInactiveContractProviders(
          other.database(),
          f.reader,
          key,
          pin(),
          'm4b',
          other.database('operator'),
        ),
        key,
      );
      await http()
        .patch('/users/profile')
        .set(headers())
        .send({ name: 'refused' })
        .expect(503);
    } finally {
      await other.dispose();
    }
  });
  test('unknown fenced authentication COMMIT produces unavailable, never a successful profile response', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      await h.app.close();
      h = await inactiveContractHttp(
        createInactiveContractProviders(
          f.database('runtime', port),
          f.reader,
          key,
          pin(),
          'm4b',
          f.database('operator'),
        ),
        key,
      );
      proxy.arm();
      await http()
        .patch('/users/profile')
        .set(headers())
        .send({ name: 'not-dispatched' })
        .expect(503);
      expect(
        (
          await f.appRoot.query<{ name: string }>(
            'SELECT name FROM lc_app.users WHERE id=$1',
            [M4B_OWNER],
          )
        ).rows[0].name,
      ).toBe('One');
    } finally {
      await proxy.close();
    }
  });
  test('SELF-REVIEW: reset recovery preserves the expected-epoch validation message', async () => {
    const result = await http()
      .get('/progress/ignored/reset-receipts/missing?expectedEpoch=bad')
      .set(headers())
      .expect(400);
    expect(result.body).toMatchObject({
      code: 'INVALID_PROGRESS_EPOCH',
      message: 'A valid expected epoch is required',
    });
  });
  test('actual Community controller creates text, reacts, edits and deletes with frozen replay', async () => {
    const create = () =>
      http()
        .post('/community/posts')
        .set(headers())
        .set('x-idempotency-key', 'post:m6b')
        .send({ learningLanguage: 'English', text: 'Hello' });
    const a = await create().expect(201),
      b = await create().expect(201);
    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({
      userId: M4B_OWNER,
      userName: 'One',
      text: 'Hello',
    });
    const id = (a.body as { _id: string })._id;
    const other = bearer(jwt.sign({ sub: M4B_OTHER }));
    await http()
      .post(`/community/posts/${id}/like`)
      .set({ ...headers(), Authorization: other })
      .set('x-idempotency-key', 'like:m6b')
      .send({ liked: true })
      .expect(201);
    await http()
      .put(`/community/posts/${id}`)
      .set(headers())
      .set('x-idempotency-key', 'edit:m6b')
      .send({ text: 'Updated', expectedRevision: 0 })
      .expect(200);
    const remove = () =>
      http()
        .delete(`/community/posts/${id}`)
        .set(headers())
        .set('x-idempotency-key', 'delete:m6b')
        .set('x-resource-revision', '1');
    expect((await remove().expect(200)).body).toEqual(
      (await remove().expect(200)).body,
    );
    expect((await create().expect(201)).body).toEqual(a.body);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_posts',
        )
      ).rows[0].n,
    ).toBe(0);
  });
  test('Community DTO/owner/revision/key errors and image denial use real HTTP boundaries', async () => {
    const created = await http()
      .post('/community/posts')
      .set(headers())
      .set('x-idempotency-key', 'post:owner')
      .send({ learningLanguage: 'en', text: 'Owner post' })
      .expect(201);
    const id = (created.body as { _id: string })._id;
    const other = bearer(jwt.sign({ sub: M4B_OTHER }));
    const forbidden = await http()
      .delete(`/community/posts/${id}`)
      .set({ ...headers(), Authorization: other })
      .set('x-idempotency-key', 'delete:other')
      .set('x-resource-revision', '0')
      .expect(403);
    expect(body(forbidden).message).toBe("Cannot mutate another user's post");
    const stale = await http()
      .delete(`/community/posts/${id}`)
      .set(headers())
      .set('x-idempotency-key', 'delete:stale')
      .set('x-resource-revision', '1')
      .expect(409);
    expect(stale.body).toMatchObject({
      code: 'STALE_RESOURCE_REVISION',
      message: 'Post changed. Refresh before deleting.',
    });
    await http()
      .post('/community/posts')
      .set(headers())
      .send({ learningLanguage: 'en', text: 'No key' })
      .expect(400);
    await http()
      .post('/community/posts')
      .set(headers())
      .set('x-idempotency-key', 'post:spoof')
      .send({ learningLanguage: 'en', text: 'spoof', userName: 'Admin' })
      .expect(400);
    await http()
      .post('/community/posts')
      .set(headers())
      .set('x-idempotency-key', 'image:blocked')
      .field('learningLanguage', 'en')
      .attach('image', Buffer.from('synthetic-bytes'), {
        filename: 'synthetic.png',
        contentType: 'image/png',
      })
      .expect(503);
    await http()
      .get('/community/posts')
      .set('Authorization', token)
      .expect(200);
  });
});
