// Cross-container HTTP: actual Nest controllers/Passport/DTOs -> fenced real PG.
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { JwtService } from '@nestjs/jwt';
import { stagingState } from './local-staging.test-support';
import { waitForDatabase } from './coordination-fault.test-support';
import {
  M4B_OWNER,
  M4B_OTHER,
  M4B_TIMELINE,
} from './coordination-test-support';
jest.setTimeout(60000);
const state = stagingState();
const jwt = new JwtService({ secret: state.jwt });
const token = (sub = M4B_OWNER) =>
  'Bearer ' + jwt.sign({ sub }, { expiresIn: '1h', algorithm: 'HS256' });
interface WireBody {
  id: string;
  _id: string;
  name: string;
  user: { id: string };
  access_token: string;
  data: { xpEarned: number };
  progressEpoch: number;
  reviewCount: number;
  items: { _id: string }[];
}
async function http<T = WireBody>(
  method: string,
  route: string,
  data?: unknown,
  options: {
    actor?: string;
    key?: string;
    server?: string;
    headers?: Record<string, string>;
    protocol?: boolean;
  } = {},
) {
  const headers: Record<string, string> = {
    Authorization: token(options.actor),
    ...(options.protocol === false
      ? {}
      : { 'x-client-protocol': '2', 'x-data-timeline': M4B_TIMELINE }),
    ...options.headers,
  };
  if (data !== undefined) headers['content-type'] = 'application/json';
  if (options.key) headers['x-idempotency-key'] = options.key;
  const response = await fetch(
    'http://' + (options.server ?? 'backend-a') + ':3000' + route,
    {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(20000),
    },
  );
  return {
    status: response.status,
    body: (await response.json()) as T,
  };
}
async function admin(store: 'app' | 'authority') {
  const credentialRole = store === 'app' ? 'ADMIN' : 'AUDIT';
  const c = new Client({
    host: store === 'app' ? 'app-postgres' : 'authority-postgres',
    database: store === 'app' ? 'lc_app_m3a' : 'lc_authority_m4b',
    user: store === 'app' ? 'lc_app_bootstrap' : 'lc_m4b_authority_bootstrap',
    password: process.env[`M3A_${credentialRole}_PASSWORD`],
    connectionTimeoutMillis: 2000,
  });
  await c.connect();
  return c;
}
describe('M6-D STAGING END-TO-END VERIFIED (inference is SIMULATED ONLY)', () => {
  test('actual password login and two independent backend processes share only disposable PG state', async () => {
    const r = await http('POST', '/auth/login', {
      email: 'one@example.invalid',
      password: state.password,
    });
    expect(r.status).toBe(201);
    expect(r.body.user.id).toBe(M4B_OWNER);
    expect(r.body.user).not.toHaveProperty('passwordHash');
    expect(jwt.verify<{ sub: string }>(r.body.access_token).sub).toBe(
      M4B_OWNER,
    );
    expect(
      (await http('GET', '/users/me', undefined, { server: 'backend-b' })).body
        .id,
    ).toBe(M4B_OWNER);
    expect(
      (
        await http('POST', '/auth/login', {
          email: 'one@example.invalid',
          password: state.password + '-wrong',
        })
      ).status,
    ).toBe(401);
  });
  test('real root/health/liveness remain distinct from unsupported business readiness', async () => {
    for (const server of ['backend-a', 'backend-b']) {
      const base = 'http://' + server + ':3000';
      expect(await (await fetch(base + '/')).text()).toBe('Hello World!');
      expect((await http('GET', '/health', undefined, { server })).status).toBe(
        200,
      );
      expect(
        (await http('GET', '/health/live', undefined, { server })).body,
      ).toEqual({ status: 'ok' });
      const ready = await fetch(base + '/health/ready');
      expect(ready.status).toBe(503);
      expect(ready.headers.get('cache-control')).toBe('no-store');
      expect(
        (await http('GET', '/compatibility', undefined, { server })).status,
      ).toBe(404);
    }
  });
  test('real multipart pronunciation contract with explicitly simulated transcription on both processes', async () => {
    for (const server of ['backend-a', 'backend-b']) {
      const body = new FormData();
      body.set('targetText', 'Synthetic speech');
      body.set('targetLanguage', 'en');
      body.set(
        'audio',
        new Blob(['synthetic bytes'], { type: 'audio/wav' }),
        'fixture.wav',
      );
      const r = await fetch('http://' + server + ':3000/pronunciation/assess', {
        method: 'POST',
        headers: {
          Authorization: token(),
          'x-client-protocol': '2',
          'x-data-timeline': M4B_TIMELINE,
        },
        body,
        signal: AbortSignal.timeout(20000),
      });
      expect(r.status).toBe(201);
      expect(await r.json()).toMatchObject({
        recognizedText: 'Synthetic speech',
        pronunciationScore: 100,
        result: 'correct',
      });
    }
  });
  test('public lesson summary/detail responses and invalid filters', async () => {
    const list = await http<WireBody[]>('GET', '/lessons');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).not.toHaveProperty('questions');
    expect((await http('GET', '/lessons/fixture-en-one')).status).toBe(200);
    expect((await http('GET', '/lessons/absent')).status).toBe(404);
    expect((await http('GET', '/lessons?targetLanguage=invalid')).status).toBe(
      400,
    );
  });
  test('guard rejects missing, wrong signature, stale, algorithm and foreign subjects', async () => {
    for (const authorization of [
      '',
      'Bearer invalid',
      'Bearer ' + jwt.sign({ sub: M4B_OWNER }, { expiresIn: -1 }),
      'Bearer ' + jwt.sign({ sub: M4B_OWNER }, { algorithm: 'HS384' }),
      token('ffffffffffffffffffffffff'),
    ]) {
      expect(
        (
          await http(
            'PATCH',
            '/users/profile',
            { name: 'denied' },
            { headers: { Authorization: authorization } },
          )
        ).status,
      ).toBe(401);
    }
  });
  test('profile whitelist, Unicode and principal ownership survive real requests', async () => {
    expect(
      (
        await http('PATCH', '/users/profile', {
          name: 'İpek 😀',
          targetLanguage: 'German',
        })
      ).status,
    ).toBe(200);
    expect(
      (await http('GET', '/users/me', undefined, { server: 'backend-b' })).body,
    ).toMatchObject({ name: 'İpek 😀', targetLanguage: 'de' });
    expect(
      (await http('PATCH', '/users/profile', { name: 'X', userId: M4B_OTHER }))
        .status,
    ).toBe(400);
    expect(
      (await http('GET', '/users/me', undefined, { actor: M4B_OTHER })).body
        .name,
    ).toBe('Two');
  });
  test('mutation headers cannot be omitted or rebound by caller', async () => {
    expect(
      (
        await http(
          'PATCH',
          '/users/profile',
          { name: 'X' },
          { protocol: false },
        )
      ).status,
    ).toBe(426);
    expect(
      (
        await http(
          'PATCH',
          '/users/profile',
          { name: 'X' },
          { headers: { 'x-data-timeline': randomUUID() } },
        )
      ).status,
    ).toBe(409);
  });
  test('complete lifecycle: one award, max score, owned snapshot, reset and permanent recovery receipt', async () => {
    const progress = await http('GET', '/progress/ignored?targetLanguage=en');
    const epoch = progress.body.progressEpoch;
    const complete = (score: number) =>
      http('POST', '/progress/' + M4B_OTHER + '/complete-lesson', {
        lessonId: 'fixture-en-one',
        score,
        progressEpoch: epoch,
      });
    expect((await complete(90)).body.data.xpEarned).toBe(10);
    expect((await complete(95)).body.data.xpEarned).toBe(0);
    const snapshot = await http(
      'GET',
      '/progress/' + M4B_OTHER + '?targetLanguage=en',
    );
    expect(snapshot.body).toMatchObject({
      userId: M4B_OWNER,
      stats: { totalXp: 10, completedLessonsCount: 1 },
    });
    const key = randomUUID();
    const reset = await http(
      'DELETE',
      '/progress/ignored',
      { expectedEpoch: epoch },
      { key },
    );
    expect(reset.status).toBe(200);
    expect(
      await http(
        'DELETE',
        '/progress/ignored',
        { expectedEpoch: epoch },
        { key, server: 'backend-b' },
      ),
    ).toEqual(reset);
    expect(
      await http(
        'GET',
        '/progress/ignored/reset-receipts/' + key + '?expectedEpoch=' + epoch,
      ),
    ).toEqual(reset);
    expect((await complete(100)).status).toBe(409);
  });
  test('reset races completion across independent instances; stale work never reappears', async () => {
    const epoch = (await http('GET', '/progress/ignored')).body.progressEpoch;
    const [reset, complete] = await Promise.all([
      http(
        'DELETE',
        '/progress/ignored',
        { expectedEpoch: epoch },
        { key: randomUUID() },
      ),
      http(
        'POST',
        '/progress/ignored/complete-lesson',
        { lessonId: 'fixture-en-one', score: 100, progressEpoch: epoch },
        { server: 'backend-b' },
      ),
    ]);
    expect(reset.status).toBe(200);
    expect([201, 409]).toContain(complete.status);
    expect(
      (await http('GET', '/progress/ignored?targetLanguage=en')).body,
    ).toMatchObject({
      progressEpoch: epoch + 1,
      stats: { totalXp: 0, completedLessonsCount: 0 },
    });
  });
  test('two HTTP writers observed waiting on A0 converge on one immutable mutation receipt', async () => {
    const root = await admin('app');
    const c = new Client({
      host: 'app-postgres',
      database: state.appName,
      user: 'lc_app_bootstrap',
      password: process.env.M3A_ADMIN_PASSWORD,
      connectionTimeoutMillis: 2000,
    });
    await c.connect();
    let pending: Promise<Awaited<ReturnType<typeof http>>[]> | undefined;
    try {
      await c.query('BEGIN');
      await c.query(
        "SELECT 1 FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE",
      );
      const key = randomUUID(),
        input = { learningLanguage: 'en', text: 'Concurrent A0 ' + key };
      pending = Promise.all(
        ['backend-a', 'backend-b'].map((server) =>
          http('POST', '/community/posts', input, { key, server }),
        ),
      );
      await waitForDatabase(
        async () =>
          (
            await root.query<{ ready: boolean }>(
              "SELECT count(*)>=2 AS ready FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' AND query LIKE '%m4b_touch_fence%'",
              [state.appName],
            )
          ).rows[0].ready,
      );
      await c.query('COMMIT');
      const results = await pending;
      expect(results[0].status).toBe(201);
      expect(results[1]).toEqual(results[0]);
      const count = await c.query<{ n: string }>(
        'SELECT count(*)::text n FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_id=$2',
        [M4B_OWNER, key],
      );
      expect(count.rows[0].n).toBe('1');
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      await pending?.catch(() => undefined);
      await c.end();
      await root.end();
    }
  });
  test('all four card mutation routes retain identity, SRS, ownership and tombstones (context SIMULATED ONLY)', async () => {
    const input = {
        targetWord: 'word-' + randomUUID(),
        turkishTranslation: 'kelime',
        targetLanguage: 'en',
      },
      key = randomUUID();
    const created = await http('POST', '/flashcards', input, { key });
    expect(created.status).toBe(201);
    const id = created.body._id;
    expect(
      await http('POST', '/flashcards', input, { key, server: 'backend-b' }),
    ).toEqual(created);
    expect(
      (
        await http(
          'POST',
          '/flashcards',
          { ...input, targetWord: 'changed' },
          { key },
        )
      ).status,
    ).toBe(409);
    const reviewKey = randomUUID();
    const reviewed = await http(
      'PUT',
      '/flashcards/' + id + '/review',
      { score: 5 },
      { key: reviewKey },
    );
    expect(reviewed.status).toBe(200);
    expect(
      (
        await http(
          'PUT',
          '/flashcards/' + id + '/review',
          { score: 5 },
          { key: reviewKey, server: 'backend-b' },
        )
      ).body.reviewCount,
    ).toBe(1);
    expect(
      (
        await http(
          'PUT',
          '/flashcards/' + id + '/review',
          { score: 6 },
          { key: randomUUID() },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await http('DELETE', '/flashcards/' + id, undefined, {
          key: randomUUID(),
          actor: M4B_OTHER,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await http(
          'PUT',
          '/flashcards/' + id,
          { note: 'updated' },
          { key: randomUUID() },
        )
      ).status,
    ).toBe(200);
    const all = await http<WireBody[]>(
      'GET',
      '/flashcards/all?targetLanguage=en',
    );
    expect(all.status).toBe(200);
    expect(all.body.some((card) => card._id === id)).toBe(true);
    expect(
      (await http('GET', '/flashcards/due?targetLanguage=en')).status,
    ).toBe(200);
    const deleteKey = randomUUID(),
      deleted = await http('DELETE', '/flashcards/' + id, undefined, {
        key: deleteKey,
      });
    expect(deleted.status).toBe(200);
    expect(
      await http('DELETE', '/flashcards/' + id, undefined, {
        key: deleteKey,
        server: 'backend-b',
      }),
    ).toEqual(deleted);
    expect(
      (
        await http(
          'PUT',
          '/flashcards/' + id + '/review',
          { score: 5 },
          { key: reviewKey },
        )
      ).body,
    ).toEqual({ _id: id });
  });
  test('card mutation without durable identity is refused', async () => {
    expect(
      (
        await http('PUT', '/flashcards/333333333333333333333333/review', {
          score: 4,
        })
      ).status,
    ).toBe(400);
  });
  test('chat persistence/replay/owned history/clear (reply SIMULATED ONLY)', async () => {
    const key = randomUUID(),
      message = { message: 'hello', language: 'en', targetLanguage: 'English' };
    const result = await http('POST', '/ai-coach/chat', message, { key });
    expect(result.status).toBe(201);
    expect(
      await http('POST', '/ai-coach/chat', message, {
        key,
        server: 'backend-b',
      }),
    ).toEqual(result);
    expect(
      (await http('GET', '/ai-coach/history?targetLanguage=en')).body,
    ).toHaveLength(2);
    expect(
      (
        await http('GET', '/ai-coach/history?targetLanguage=en', undefined, {
          actor: M4B_OTHER,
        })
      ).body,
    ).toEqual([]);
    const clearKey = randomUUID(),
      cleared = await http(
        'DELETE',
        '/ai-coach/clear?targetLanguage=en',
        undefined,
        { key: clearKey },
      );
    expect(cleared.status).toBe(200);
    expect(
      await http('DELETE', '/ai-coach/clear?targetLanguage=en', undefined, {
        key: clearKey,
        server: 'backend-b',
      }),
    ).toEqual(cleared);
    expect(
      (await http('GET', '/ai-coach/history?targetLanguage=en')).body,
    ).toEqual([]);
  });
  test('community text CRUD, CAS, desired reaction, replay and cross-user rejection', async () => {
    const key = randomUUID(),
      input = { learningLanguage: 'en', text: 'staging only' };
    const created = await http('POST', '/community/posts', input, { key });
    expect(created.status).toBe(201);
    expect(
      await http('POST', '/community/posts', input, {
        key,
        server: 'backend-b',
      }),
    ).toEqual(created);
    const id = created.body._id;
    expect(
      (
        await http(
          'PUT',
          '/community/posts/' + id,
          { text: 'stolen', expectedRevision: 0 },
          { key: randomUUID(), actor: M4B_OTHER },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await http(
          'POST',
          '/community/posts/' + id + '/like',
          { liked: true },
          { key: randomUUID(), actor: M4B_OTHER },
        )
      ).status,
    ).toBe(201);
    const updated = await http(
      'PUT',
      '/community/posts/' + id,
      { text: 'edited', expectedRevision: 0 },
      { key: randomUUID() },
    );
    expect(updated.status).toBe(200);
    expect(
      (
        await http(
          'PUT',
          '/community/posts/' + id,
          { text: 'stale', expectedRevision: 0 },
          { key: randomUUID() },
        )
      ).status,
    ).toBe(409);
    const feed = await http('GET', '/community/posts?language=en');
    expect(feed.body.items.some((p) => p._id === id)).toBe(true);
    const deleteKey = randomUUID(),
      options = { key: deleteKey, headers: { 'x-resource-revision': '1' } };
    const deleted = await http(
      'DELETE',
      '/community/posts/' + id,
      undefined,
      options,
    );
    expect(deleted.status).toBe(200);
    expect(
      await http('DELETE', '/community/posts/' + id, undefined, {
        ...options,
        server: 'backend-b',
      }),
    ).toEqual(deleted);
  });
  test.each(['app', 'authority'] as const)(
    'real %s disconnect suppresses success and recovers without fallback',
    async (store) => {
      const root = await admin(store),
        name = store === 'app' ? state.appName : state.authorityName;
      try {
        await root.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
        await root.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',
          [name],
        );
        const refused = await http('PATCH', '/users/profile', {
          name: 'must-not-commit',
        });
        expect(refused.status).toBe(503);
        expect(refused.body).not.toHaveProperty('password');
      } finally {
        await root.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
        await root.end();
      }
      expect(
        (await http('GET', '/users/me', undefined, { server: 'backend-b' }))
          .body.name,
      ).toBe('İpek 😀');
    },
  );
  test('unsupported allocation and media routes fail closed', async () => {
    expect((await http('POST', '/auth/guest')).status).toBe(503);
    expect(
      (
        await http('POST', '/auth/register', {
          name: 'New',
          email: 'new@example.invalid',
          password: state.password,
        })
      ).status,
    ).toBe(503);
    expect((await http('GET', '/uploads/community/arbitrary')).status).toBe(
      404,
    );
  });
  test('actual writing service and provider pipeline use local inference only (SIMULATED ONLY)', async () => {
    const result = await http('POST', '/ai-coach/writing-check', {
      topic: 'Local test',
      text: 'A synthetic sentence.',
      language: 'en',
      targetLanguage: 'en',
    });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      grammarScore: 80,
      overallScore: 85,
      corrections: [],
      improvedVersion: 'A synthetic sentence.',
    });
    expect(
      (
        await http('POST', '/ai-coach/writing-check', {
          topic: 'T',
          text: 'T',
          language: 'en',
          targetLanguage: 'en',
          userId: M4B_OTHER,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await http(
          'POST',
          '/ai-coach/writing-check',
          { topic: 'T', text: 'T', language: 'en', targetLanguage: 'en' },
          { protocol: false },
        )
      ).status,
    ).toBe(426);
  });
  test('retained permanent mutation receipt is identical across backend process restarts', async () => {
    const result = await http(
      'POST',
      '/community/posts',
      { learningLanguage: 'en', text: 'Permanent restart proof' },
      { key: 'm6d:restart-proof', server: 'backend-b' },
    );
    expect(result.status).toBe(201);
    const file = '/evidence/m6d-restart-proof.json';
    if (existsSync(file))
      expect(result.body).toEqual(
        JSON.parse(readFileSync(file, 'utf8')) as unknown,
      );
    else
      writeFileSync(file, JSON.stringify(result.body), {
        flag: 'wx',
        mode: 0o600,
      });
  });
});
