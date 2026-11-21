import { createGenerationFixture } from './generation-test-support';
import { coordinationCatalogDigest } from './coordination-migrations';
import {
  loadInactiveRuntime,
  verifyInactiveRuntime,
  migrateInactiveRuntime,
} from './inactive-runtime-migrations';
import { createInactiveFixture } from './inactive-runtime.test-support';
import { PrincipalAllocation } from './principal-allocation';
import { createInactiveRuntime } from './inactive-runtime';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { M4B_TIMELINE } from './coordination-test-support';
import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import {
  CommitBoundaryProxy,
  stopCoordinationWorker,
  waitForDatabase,
} from './coordination-fault.test-support';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { getConnectionToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { inactiveJwtScope } from './inactive-runtime-contract';
import { IsolatedHighWater } from './isolated-high-water';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedWriteTransactions } from './isolated-write-transaction';
import { IsolatedRecoveryOrchestrator } from './isolated-recovery-orchestrator';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { TrafficLifecycle } from '../operations/traffic-lifecycle.service';
import { ConfigService } from '@nestjs/config';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';
import { SyntheticInference } from './synthetic-inference.test-support';

interface Message {
  event: string;
  port?: number;
  id?: string;
  category?: string;
}
interface AllocationProofRow {
  tenant: string;
  kind: string;
  operation_id: string;
  user_id: string;
  recovery_sha256: string;
  request_sha256: string;
}
function tokenFrom(response: { body: unknown }): string {
  const body = response.body as { access_token?: unknown } | undefined;
  if (typeof body?.access_token !== 'string') throw Error('TOKEN_REQUIRED');
  return body.access_token;
}
function worker(input: Record<string, unknown>) {
  const child = fork(
    resolve(__dirname, 'inactive-runtime-process.test-support.ts'),
    [],
    {
      execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {
        PATH: process.env.PATH,
        NODE_PATH: process.env.NODE_PATH,
        TS_NODE_PROJECT: process.env.TS_NODE_PROJECT,
        NODE_ENV: 'test',
        APPLICATION_PG_DISPOSABLE: 'true',
      },
    },
  );
  const messages: Message[] = [];
  child.on('message', (message: Message) => messages.push(message));
  child.send(input);
  return {
    child,
    messages,
    wait: async (event: string | readonly string[]) => {
      const expected = typeof event === 'string' ? [event] : event;
      // IPC startup includes ts-node + real Nest initialization, unlike a SQL
      // barrier. Match the existing coordination worker's bounded 10s budget.
      const deadline = Date.now() + 10000;
      while (
        !messages.some((m) => expected.includes(m.event) || m.event === 'ERROR')
      ) {
        if (child.exitCode !== null || child.signalCode !== null)
          throw Error('WP1_WORKER_EXITED');
        if (Date.now() >= deadline) throw Error('WP1_WORKER_STARTUP_TIMEOUT');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const found = messages.find((m) => expected.includes(m.event));
      if (!found)
        throw Error(
          'WP1_WORKER_' + messages.find((m) => m.event === 'ERROR')?.category,
        );
      return found;
    },
  };
}
const body = () => ({
  name: 'Synthetic principal',
  email: randomUUID() + '@example.invalid',
  password: randomBytes(20).toString('hex'),
});
const intent = () => ({
  key: randomUUID(),
  secret: randomBytes(32).toString('hex'),
});
const allocateHttp = async (
  base: string,
  q: ReturnType<typeof intent>,
  input?: ReturnType<typeof body>,
) =>
  fetch(base + (input ? '/auth/register' : '/auth/guest'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Protocol': '2',
      'X-Data-Timeline': M4B_TIMELINE,
      'X-Idempotency-Key': q.key,
      'X-Allocation-Token': q.secret,
    },
    body: JSON.stringify(input ?? {}),
  });

jest.setTimeout(120000);
describe('WP1 real isolated unified runtime', () => {
  test('metadata budget diagnostic uses the exact schema verifier with real restricted clients', async () => {
    const f = await createInactiveFixture();
    const deps = f.dependencies();
    try {
      for (const db of [deps.metadata, deps.database]) {
        const started = Date.now();
        try {
          await db.withClient(async (c) => {
            const begin = Date.now();
            await verifyInactiveRuntime(c, db.config);
            console.log(
              'WP1_SCHEMA_TIMING',
              db.config.role,
              Date.now() - begin,
            );
            if (db.config.role === 'lc_app_reference') {
              const before = await deps.authority.snapshot();
              const beginBinding = Date.now();
              const binding = await c.query<{ valid: boolean }>(
                'SELECT lc_app.wp1_read_binding($1::jsonb) AS valid',
                [JSON.stringify(before)],
              );
              expect(binding.rows[0].valid).toBe(true);
              console.log('WP1_BINDING_TIMING', Date.now() - beginBinding);
            }
          });
          console.log(
            'WP1_CHECKOUT_TIMING',
            db.config.role,
            Date.now() - started,
          );
        } catch (e) {
          const error = e as { category?: string; sqlState?: string };
          console.log(
            'WP1_SCHEMA_FAILURE',
            db.config.role,
            Date.now() - started,
            error.category,
            error.sqlState,
          );
          throw e;
        }
      }
    } finally {
      await deps.metadata.close();
      await deps.database.close();
      await deps.authority.close();
      await f.dispose();
    }
  });
  test('reviewed successor catalog matches its fixed manifest without adopting or installing data', async () => {
    const f = await createGenerationFixture();
    const c = f.appMigrator;
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE lc_app_owner');
      await c.query(loadInactiveRuntime().sql);
      const digest = await coordinationCatalogDigest(c, 'application');
      console.log('WP1_CATALOG_SHA256', digest);
      expect(digest).toBe(loadInactiveRuntime().manifest.catalogSha256);
    } finally {
      await c.query('ROLLBACK');
      await f.dispose();
    }
  });
  test('durable registration replays the same identity on the combined witnessed profile', async () => {
    const f = await createInactiveFixture();
    try {
      const allocation = new PrincipalAllocation(
        f.database(),
        f.authority(),
        f.key,
        'isolated-wp1-only',
        { dataTimelineId: M4B_TIMELINE, generation: '1' },
      );
      const body = {
        name: 'Allocation',
        email: randomUUID() + '@example.invalid',
        password: randomBytes(20).toString('hex'),
      };
      const key = randomUUID(),
        secret = randomBytes(32).toString('hex');
      const first = await allocation.register(body, key, secret);
      const second = await allocation.register(body, key, secret);
      expect(second.user.id).toBe(first.user.id);
      expect(
        (
          await f.appRoot.query<{ user_id: string }>(
            'SELECT user_id FROM lc_app.principal_allocations',
          )
        ).rows.map((r) => r.user_id),
      ).toEqual([first.user.id]);
    } finally {
      await f.dispose();
    }
  });
  test('real Nest module composes auth, discovery, security, metadata probe and honest readiness', async () => {
    const f = await createInactiveFixture();
    let runtime: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
    try {
      runtime = await createInactiveRuntime(f.dependencies());
      const http = () => request(runtime!.app.getHttpServer());
      const body = {
        name: 'Nest',
        email: randomUUID() + '@example.invalid',
        password: randomBytes(20).toString('hex'),
      };
      const response = await http()
        .post('/auth/register')
        .set('X-Client-Protocol', '2')
        .set('X-Data-Timeline', M4B_TIMELINE)
        .set('X-Idempotency-Key', randomUUID())
        .set('X-Allocation-Token', randomBytes(32).toString('hex'))
        .send(body)
        .expect(201);
      await http()
        .get('/users/me')
        .auth(tokenFrom(response), { type: 'bearer' })
        .expect(200);
      const discovery = await http().get('/compatibility').expect(200);
      expect(
        (discovery.body as { timelineWriteState: string }).timelineWriteState,
      ).toBe('OPEN');
      const readiness = await http().get('/health/ready').expect(503);
      expect(
        (readiness.body as { checks: { database: string } }).checks.database,
      ).toBe('ok');
      expect(
        (readiness.body as { checks: { uploads: string } }).checks.uploads,
      ).toBe('pending');
      expect(readiness.headers['cache-control']).toBe('no-store');
      expect(discovery.headers['x-content-type-options']).toBe('nosniff');
      expect(() => {
        runtime!.app.get(getConnectionToken());
      }).toThrow();
      expect(runtime.app.get(PrincipalAllocation)).toBe(runtime.allocation);
      const marker = 'LC_WP1_UNCONFIGURED_PROBE',
        previous = process.env[marker];
      try {
        process.env[marker] = 'synthetic-unconfigured';
        expect(runtime.app.get(ConfigService).get(marker)).toBeUndefined();
        expect(
          runtime.app.get(ConfigService).get(marker, 'explicit-default'),
        ).toBe('explicit-default');
      } finally {
        if (previous === undefined) delete process.env[marker];
        else process.env[marker] = previous;
      }
    } finally {
      await runtime?.app.close();
      await f.dispose();
    }
  });
  test('a newly allocated principal crosses real module boundaries for login, profile, catalog, progress, cards, chat and text community', async () => {
    const failures: string[] = [];
    const httpStatus = (status: number) => (response: request.Response) => {
      const req = response as unknown as { req: { path: string } };
      expect({
        path: req.req.path,
        status: response.status,
        failures: response.status === 503 ? failures : [],
      }).toEqual({
        path: req.req.path,
        status,
        failures: [],
      });
    };
    const f = await createInactiveFixture();
    let runtime: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
    try {
      const deps = f.dependencies();
      runtime = await createInactiveRuntime({
        ...deps,
        database: new ApplicationDatabase(deps.database.config, (event) =>
          failures.push(event.category),
        ),
        metadata: new ApplicationDatabase(deps.metadata.config, (event) =>
          failures.push(event.category),
        ),
      });
      const http = () => request(runtime!.app.getHttpServer());
      const input = body(),
        q = intent();
      const allocated = await http()
        .post('/auth/register')
        .set({
          'X-Client-Protocol': '2',
          'X-Data-Timeline': M4B_TIMELINE,
          'X-Idempotency-Key': q.key,
          'X-Allocation-Token': q.secret,
        })
        .send(input)
        .expect(httpStatus(201));
      const owner = (allocated.body as { user: { id: string } }).user.id;
      const loggedIn = await http()
        .post('/auth/login')
        .send({ email: input.email, password: input.password })
        .expect(httpStatus(201));
      expect((loggedIn.body as { user: { id: string } }).user.id).toBe(owner);
      const headers = {
        Authorization: `Bearer ${tokenFrom(loggedIn)}`,
        'X-Client-Protocol': '2',
        'X-Data-Timeline': M4B_TIMELINE,
      };
      for (const path of [
        '/',
        '/health',
        '/health/live',
        '/lessons',
        '/lessons/fixture-en-one',
      ])
        await http().get(path).expect(httpStatus(200));
      await http()
        .patch('/users/profile')
        .set(headers)
        .send({ name: 'Updated principal' })
        .expect(httpStatus(200));
      await http()
        .get('/progress/foreign-owner?targetLanguage=en')
        .set(headers)
        .expect(httpStatus(200));
      const completed = await http()
        .post('/progress/foreign-owner/complete-lesson')
        .set(headers)
        .send({ lessonId: 'fixture-en-one', score: 90, progressEpoch: 0 })
        .expect(httpStatus(201));
      expect(
        (completed.body as { data: { userId: string; xpEarned: number } }).data,
      ).toMatchObject({ userId: owner, xpEarned: 10 });
      const reset = await http()
        .delete('/progress/foreign-owner')
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-reset')
        .send({ expectedEpoch: 0 })
        .expect(httpStatus(200));
      expect(
        (
          await http()
            .get(
              '/progress/foreign-owner/reset-receipts/wp1-reset?expectedEpoch=0',
            )
            .set(headers)
            .expect(httpStatus(200))
        ).body,
      ).toEqual(reset.body);
      // Explicit fixture rows exercise reads/review/delete without simulating inference.
      const card = '444444444444444444444444';
      await f.appRoot.query(
        'INSERT INTO lc_app.flashcards(id,user_id,target_word,turkish_translation,target_language,language_key,legacy_meta) VALUES($1,$2,$3,$4,$5,$5,$6)',
        [
          card,
          owner,
          'fixture',
          'fixture',
          'en',
          {
            v: 1,
            absent: [
              'nativeLanguage',
              'nativeTranslation',
              'exampleSentence',
              'note',
              'aiContext',
            ],
            null: [],
            bsonTypes: {},
            defaultProjection: [],
          },
        ],
      );
      for (const path of [
        '/flashcards/all?targetLanguage=en',
        '/flashcards/due?targetLanguage=en',
      ])
        await http().get(path).set(headers).expect(httpStatus(200));
      await http()
        .put('/flashcards/' + card + '/review')
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-review')
        .send({ score: 5 })
        .expect(httpStatus(200));
      await http()
        .delete('/flashcards/' + card)
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-card-delete')
        .expect(httpStatus(200));
      await f.appRoot.query(
        'INSERT INTO lc_app.chat_messages(id,user_id,target_language,language_key,role,message) VALUES($1,$2,$3,$3,$4,$5)',
        ['555555555555555555555555', owner, 'en', 'user', 'fixture'],
      );
      await http()
        .get('/ai-coach/history?targetLanguage=en')
        .set(headers)
        .expect(httpStatus(200));
      await http()
        .delete('/ai-coach/clear?targetLanguage=en')
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-clear')
        .expect(httpStatus(200));
      const post = await http()
        .post('/community/posts')
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-post')
        .send({ learningLanguage: 'en', text: 'Text only' })
        .expect(httpStatus(201));
      const id = (post.body as { _id: string })._id;
      expect(id).toMatch(/^[a-f0-9]{24}$/);
      await http()
        .get('/community/posts?language=en')
        .set(headers)
        .expect(httpStatus(200));
      await http()
        .post('/community/posts/' + id + '/like')
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-like')
        .send({ liked: true })
        .expect(httpStatus(201));
      await http()
        .put('/community/posts/' + id)
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-edit')
        .send({ text: 'Edited', expectedRevision: 0 })
        .expect(httpStatus(200));
      await http()
        .delete('/community/posts/' + id)
        .set(headers)
        .set('X-Idempotency-Key', 'wp1-post-delete')
        .set('X-Resource-Revision', '1')
        .expect(httpStatus(200));
      expect(
        (
          await f.appRoot.query(
            'SELECT user_id FROM lc_app.principal_allocations',
          )
        ).rows,
      ).toEqual([{ user_id: owner }]);
      expect(
        (await f.appRoot.query('SELECT user_id FROM lc_app.progress_resets'))
          .rows,
      ).toEqual([{ user_id: owner }]);
      expect(
        (await f.appRoot.query('SELECT 1 FROM lc_app.community_posts'))
          .rowCount,
      ).toBe(0);
    } finally {
      await runtime?.app.close();
      await f.dispose();
    }
  });

  test('reserved metadata observation survives occupied business slots and shutdown denies new work', async () => {
    const f = await createInactiveFixture();
    const deps = {
      ...f.dependencies(),
      database: f.database('runtime', undefined, {
        APPLICATION_PG_POOL_MAX: '2',
      }),
    };
    let runtime: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready = 0;
    let leases: Promise<void>[] = [];
    try {
      runtime = await createInactiveRuntime(deps);
      leases = [0, 1].map(() =>
        deps.database.withClient(async () => {
          ready++;
          await held;
        }),
      );
      await waitForDatabase(() => Promise.resolve(ready === 2));
      const discovery = await request(runtime.app.getHttpServer())
        .get('/compatibility')
        .expect(200);
      expect(
        (discovery.body as { timelineWriteState: string }).timelineWriteState,
      ).toBe('OPEN');
      expect(deps.database.metrics().leased).toBe(2);
      await runtime.refresh();
      expect(runtime.readiness.snapshot().checks.database).toBe('ok');
      release();
      await Promise.all(leases);
      await runtime.app.get(TrafficLifecycle).beginShutdown();
      await request(runtime.app.getHttpServer())
        .post('/auth/guest')
        .send({})
        .expect(503);
      const stopped = await request(runtime.app.getHttpServer())
        .get('/compatibility')
        .expect(200);
      expect(
        (stopped.body as { timelineWriteState: string }).timelineWriteState,
      ).toBe('UNAVAILABLE');
      expect(runtime.readiness.snapshot().checks.database).toBe('failed');
    } finally {
      release();
      await Promise.allSettled(leases);
      await runtime?.app.close();
      await f.dispose();
    }
  });

  test('missing real provider capabilities never reach legacy synthetic fallbacks or commit fake outcomes', async () => {
    const f = await createInactiveFixture();
    const deps = f.dependencies();
    let runtime: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
    try {
      runtime = await createInactiveRuntime(deps);
      const q = intent(),
        allocated = await runtime.allocation.guest(q.key, q.secret);
      const bearer = `Bearer ${allocated.access_token}`;
      const headers = {
        Authorization: bearer,
        'X-Client-Protocol': '2',
        'X-Data-Timeline': M4B_TIMELINE,
        'X-Idempotency-Key': 'wp1-unavailable',
      };
      const http = () => request(runtime!.app.getHttpServer());
      await http()
        .post('/flashcards')
        .set(headers)
        .send({
          targetWord: 'unavailable',
          turkishTranslation: 'fixture',
          targetLanguage: 'en',
        })
        .expect(503);
      await http()
        .put('/flashcards/' + 'a'.repeat(24))
        .set(headers)
        .send({ targetWord: 'unavailable', targetLanguage: 'en' })
        .expect(503);
      await http()
        .post('/ai-coach/chat')
        .set(headers)
        .send({ message: 'Unavailable', language: 'en', targetLanguage: 'en' })
        .expect(503);
      await http()
        .post('/ai-coach/writing-check')
        .set(headers)
        .send({
          topic: 'Fixture',
          text: 'Unavailable',
          language: 'en',
          targetLanguage: 'en',
        })
        .expect(503);
      await http()
        .post('/pronunciation/assess')
        .set(headers)
        .field('targetText', 'Fixture')
        .field('targetLanguage', 'en')
        .attach('audio', Buffer.from('synthetic fixture bytes'), 'fixture.wav')
        .expect(503);
      expect(() => {
        runtime!.app.get(SyntheticInference);
      }).toThrow();
      const commands = createIsolatedServiceAdapters(
        deps.database,
        deps.authority,
        f.key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'wp1-runtime',
      );
      await expect(
        commands.flashcard(
          bearer,
          {
            type: 'create-flashcard',
            input: {
              targetWord: 'unavailable',
              turkishTranslation: 'fixture',
              targetLanguage: 'en',
            },
          },
          'wp1-direct-card',
        ),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      await expect(
        commands.sendMessage(
          bearer,
          { message: 'Unavailable', language: 'en', targetLanguage: 'en' },
          'wp1-direct-chat',
        ),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      expect(commands.providerEvidence()).toEqual({
        scope: 'UNAVAILABLE',
        contextCalls: 0,
        replyCalls: 0,
      });
      for (const table of [
        'flashcards',
        'chat_messages',
        'flashcard_operations',
        'mutation_receipts',
      ]) {
        // Table names are the fixed test allowlist above; no request supplies SQL.
        expect(
          (await f.appRoot.query('SELECT 1 FROM lc_app.' + table)).rowCount,
        ).toBe(0);
      }
    } finally {
      await runtime?.app.close();
      await f.dispose();
    }
  });

  describe('allocation authorization, concurrency and crash boundaries', () => {
    let f: Awaited<ReturnType<typeof createInactiveFixture>>;
    const children: ChildProcess[] = [];
    beforeEach(async () => {
      f = await createInactiveFixture();
    });
    afterEach(async () => {
      await Promise.all(children.splice(0).map(stopCoordinationWorker));
      await f?.dispose();
    });
    const allocator = () =>
      new PrincipalAllocation(
        f.database(),
        f.authority(),
        f.key,
        'isolated-wp1-only',
        { dataTimelineId: M4B_TIMELINE, generation: '1' },
      );
    async function server() {
      const w = worker({ ...f.workerInput(), mode: 'serve' });
      children.push(w.child);
      const ready = await w.wait('LISTENING');
      return { ...w, base: 'http://127.0.0.1:' + ready.port };
    }
    const rows = async () =>
      (
        await f.appRoot.query<AllocationProofRow>(
          'SELECT tenant,kind,operation_id,user_id,recovery_sha256,request_sha256 FROM lc_app.principal_allocations ORDER BY operation_id',
        )
      ).rows;

    test('WP1 operator coordinators reject incompatible authority profiles and reader capabilities before connecting', async () => {
      const app = f.database('operator');
      const legacy = new IsolatedAuthority(
        f.authorityConfig('operator'),
        'synthetic-m4b-tests',
      );
      const before = await f.operator.snapshot();
      const constructors = [
        (authority: IsolatedAuthority) =>
          new IsolatedCloseCoordinator(
            authority,
            app,
            'synthetic-m4b-tests',
            'wp1-runtime',
          ),
        (authority: IsolatedAuthority) =>
          new IsolatedResumeCoordinator(
            authority,
            app,
            'synthetic-m4c-resume-tests',
            'wp1-runtime',
          ),
        (authority: IsolatedAuthority) =>
          new IsolatedGenerationCoordinator(
            authority,
            app,
            'synthetic-m4e-generation-tests',
            'wp1-runtime',
          ),
        (authority: IsolatedAuthority) =>
          new IsolatedRecoveryOrchestrator(
            authority,
            app,
            'synthetic-m4d-recovery-tests',
            'wp1-runtime',
          ),
      ];
      try {
        for (const construct of constructors) {
          expect(() => construct(legacy)).toThrow('APPLICATION_PG_DISABLED');
          expect(() => construct(f.authority())).toThrow(
            'APPLICATION_PG_DISABLED',
          );
          expect(() => construct(f.operator)).not.toThrow();
        }
        expect(app.metrics().total).toBe(0);
        expect(await f.operator.snapshot()).toEqual(before);
        expect(await rows()).toHaveLength(0);
      } finally {
        await legacy.close();
      }
    });
    test('guest recovery has one durable principal and never creates a password-login credential', async () => {
      const a = allocator(),
        q = intent();
      const first = await a.guest(q.key, q.secret),
        second = await allocator().guest(q.key, q.secret);
      expect(second.user.id).toBe(first.user.id);
      expect(first.user.isGuest).toBe(true);
      expect(await rows()).toHaveLength(1);
      const s = await server();
      const replay = await allocateHttp(s.base, q);
      expect(replay.status).toBe(201);
      expect(((await replay.json()) as { user: { id: string } }).user.id).toBe(
        first.user.id,
      );
      const login = await fetch(s.base + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: first.user.email,
          password: randomUUID(),
        }),
      });
      expect(login.status).toBe(401);
    });
    test('public key alone and altered payload cannot recover an allocated identity', async () => {
      const a = allocator(),
        q = intent(),
        input = body();
      const first = await a.register(input, q.key, q.secret);
      await expect(
        a.register(input, q.key, randomBytes(32).toString('hex')),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        a.register({ ...input, name: 'Changed intent' }, q.key, q.secret),
      ).rejects.toMatchObject({ status: 409 });
      expect((await rows()).map((r) => r.user_id)).toEqual([first.user.id]);
    });
    test('same email with a different operation is a collision, never a silent remapping', async () => {
      const a = allocator(),
        input = body(),
        one = intent(),
        two = intent();
      const first = await a.register(input, one.key, one.secret);
      await expect(
        a.register(input, two.key, two.secret),
      ).rejects.toMatchObject({ status: 409 });
      expect((await rows()).map((r) => r.user_id)).toEqual([first.user.id]);
      expect(
        (
          await f.appRoot.query('SELECT id FROM lc_app.users WHERE email=$1', [
            input.email,
          ])
        ).rowCount,
      ).toBe(1);
    });
    test('invalid and missing request identity fails before any allocation row', async () => {
      const a = allocator(),
        input = body();
      for (const [key, secret] of [
        [undefined, undefined],
        ['', randomBytes(32).toString('hex')],
        [randomUUID(), 'short'],
        ['bad key', randomBytes(32).toString('hex')],
        [randomUUID(), ['duplicate']],
      ])
        await expect(a.register(input, key, secret)).rejects.toMatchObject({
          status: 400,
        });
      await expect(
        a.register(
          { ...input, email: 'reserved@guest.lingua.local' },
          randomUUID(),
          randomBytes(32).toString('hex'),
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        a.register(
          { ...input, name: '\ud800' },
          randomUUID(),
          randomBytes(32).toString('hex'),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(await rows()).toHaveLength(0);
    });
    test('two independent Nest processes converge on one same-principal allocation', async () => {
      const a = await server(),
        b = await server(),
        q = intent(),
        input = body();
      const responses = await Promise.all([
        allocateHttp(a.base, q, input),
        allocateHttp(b.base, q, input),
      ]);
      expect(responses.map((r) => r.status)).toEqual([201, 201]);
      const ids = await Promise.all(
        responses.map(
          async (r) => ((await r.json()) as { user: { id: string } }).user.id,
        ),
      );
      expect(ids[0]).toBe(ids[1]);
      expect((await rows()).map((r) => r.user_id)).toEqual([ids[0]]);
    });
    test('two independent Nest processes allocate distinct principals without cross-request identity bleed', async () => {
      const a = await server(),
        b = await server();
      const responses = await Promise.all([
        allocateHttp(a.base, intent(), body()),
        allocateHttp(b.base, intent(), body()),
      ]);
      expect(responses.map((r) => r.status)).toEqual([201, 201]);
      const ids = await Promise.all(
        responses.map(
          async (r) => ((await r.json()) as { user: { id: string } }).user.id,
        ),
      );
      expect(new Set(ids).size).toBe(2);
      expect(await rows()).toHaveLength(2);
    });
    test('concurrent different allocation keys for one email yield exactly one success', async () => {
      const a = await server(),
        b = await server(),
        input = body();
      const responses = await Promise.all([
        allocateHttp(a.base, intent(), input),
        allocateHttp(b.base, intent(), input),
      ]);
      expect({
        statuses: responses.map((r) => r.status).sort(),
        failures: responses.some((r) => r.status === 503)
          ? [...a.messages, ...b.messages].filter(
              (m) => m.event === 'DIAGNOSTIC',
            )
          : [],
      }).toEqual({ statuses: [201, 409], failures: [] });
      expect(await rows()).toHaveLength(1);
    });
    test('independent allocation workers preserve explicit collision categories', async () => {
      const input = body();
      const workers = [intent(), intent()].map((q) =>
        worker({
          ...f.workerInput(),
          mode: 'allocate',
          kind: 'register',
          body: input,
          operation: q.key,
          secret: q.secret,
        }),
      );
      children.push(...workers.map((w) => w.child));
      // This waits for an OS process result, not a five-second SQL barrier.
      // Preserve the bounded IPC budget and still assert the exact collision below.
      await Promise.all(workers.map((w) => w.wait(['ALLOCATED', 'ERROR'])));
      expect(
        workers
          .flatMap((w) => w.messages)
          .filter((m) => m.event !== 'DIAGNOSTIC')
          .map((m) => m.category ?? m.event)
          .sort(),
      ).toEqual(['ALLOCATED', 'HTTP_409']);
      expect(await rows()).toHaveLength(1);
    });
    test('cross-store JWT audience is denied even when a signing key and subject are shared', async () => {
      const s = await server(),
        q = intent();
      const r = await allocateHttp(s.base, q, body());
      expect(r.status).toBe(201);
      const value = (await r.json()) as { user: { id: string } };
      const foreign = new JwtService({ secret: f.key }).sign(
        { sub: value.user.id },
        {
          algorithm: 'HS256',
          expiresIn: '1h',
          ...inactiveJwtScope({
            ...f.appIdentity,
            databaseInstanceId: randomUUID(),
          }),
        },
      );
      const response = await fetch(s.base + '/users/me', {
        headers: { Authorization: `Bearer ${foreign}` },
      });
      expect(response.status).toBe(401);
      const c = await f.appClient();
      await expect(
        c.query(
          'INSERT INTO lc_app.principal_allocations(tenant,kind,operation_id,recovery_sha256,request_sha256,user_id,data_timeline_id) VALUES($1,$2,$3,$4,$4,$5,$6)',
          [
            'foreign-store',
            'register',
            randomUUID(),
            'a'.repeat(64),
            '111111111111111111111111',
            M4B_TIMELINE,
          ],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });
    test('lost actual PostgreSQL COMMIT acknowledgement preserves one recoverable allocation', async () => {
      const proxy = new CommitBoundaryProxy(
        'app-postgres',
        'drop-after-commit',
      );
      const port = await proxy.listen(),
        q = intent(),
        input = body();
      try {
        proxy.armOnQuery('INSERT INTO lc_app.principal_allocations');
        const w = worker({
          ...f.workerInput(port),
          mode: 'allocate',
          kind: 'register',
          body: input,
          operation: q.key,
          secret: q.secret,
        });
        children.push(w.child);
        await proxy.reached;
        const failed = await w.wait('ERROR');
        expect(failed.category).toBe('UNKNOWN_COMMIT');
        const before = await rows();
        expect(before).toHaveLength(1);
        const fresh = worker({
          ...f.workerInput(),
          mode: 'allocate',
          kind: 'register',
          body: input,
          operation: q.key,
          secret: q.secret,
        });
        children.push(fresh.child);
        const recovered = await fresh.wait('ALLOCATED');
        expect(recovered.id).toBe(before[0].user_id);
        expect(await rows()).toEqual(before);
      } finally {
        await proxy.close();
      }
    });
    test('process death after user/receipt INSERT but before COMMIT rolls back both and retry succeeds', async () => {
      const proxy = new CommitBoundaryProxy(
        'app-postgres',
        'pause-before-commit',
      );
      const port = await proxy.listen(),
        q = intent(),
        input = body();
      let closed = false;
      try {
        proxy.armOnQuery('INSERT INTO lc_app.principal_allocations');
        const w = worker({
          ...f.workerInput(port),
          mode: 'allocate',
          kind: 'register',
          body: input,
          operation: q.key,
          secret: q.secret,
        });
        children.push(w.child);
        await proxy.reached;
        await stopCoordinationWorker(w.child);
        await proxy.close();
        closed = true;
        expect(await rows()).toHaveLength(0);
        expect(
          (
            await f.appRoot.query(
              'SELECT id FROM lc_app.users WHERE email=$1',
              [input.email],
            )
          ).rowCount,
        ).toBe(0);
        const result = await allocator().register(input, q.key, q.secret);
        expect(result.user.id).toMatch(/^[a-f0-9]{24}$/);
        expect(await rows()).toHaveLength(1);
      } finally {
        if (!closed) await proxy.close();
      }
    });
    test('HTTP identity persists after an actual Nest process restart', async () => {
      const a = await server(),
        q = intent(),
        input = body();
      const first = await allocateHttp(a.base, q, input);
      expect(first.status).toBe(201);
      const id = ((await first.json()) as { user: { id: string } }).user.id;
      a.child.send('stop');
      await a.wait('CLOSED');
      await stopCoordinationWorker(a.child);
      const b = await server();
      const second = await allocateHttp(b.base, q, input);
      expect(second.status).toBe(201);
      expect(((await second.json()) as { user: { id: string } }).user.id).toBe(
        id,
      );
      expect(await rows()).toHaveLength(1);
    });
    test('global security, CORS, protocol and DTO boundaries run on the actual inactive module', async () => {
      const s = await server();
      const cors = await fetch(s.base + '/auth/register', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://inactive.example.invalid',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'X-Allocation-Token',
        },
      });
      expect(cors.status).toBe(204);
      expect(
        cors.headers.get('access-control-allow-headers')?.toLowerCase(),
      ).toContain('x-allocation-token');
      const badOrigin = await fetch(s.base + '/auth/register', {
        method: 'POST',
        headers: {
          Origin: 'https://foreign.example.invalid',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body()),
      });
      expect(badOrigin.status).toBe(403);
      const missing = await fetch(s.base + '/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body()),
      });
      expect(missing.status).toBe(426);
      const q = intent();
      const invalid = await fetch(s.base + '/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Protocol': '2',
          'X-Data-Timeline': M4B_TIMELINE,
          'X-Idempotency-Key': q.key,
          'X-Allocation-Token': q.secret,
        },
        body: JSON.stringify({ ...body(), userId: '111111111111111111111111' }),
      });
      expect(invalid.status).toBe(400);
      expect(await rows()).toHaveLength(0);
    });
    test('CLOSE blocks allocation and discovery observes closure on the unified profile', async () => {
      const s = await server(),
        q = intent(),
        input = body();
      await f.coordinator.control(await f.plan());
      const response = await allocateHttp(s.base, q, input);
      expect(response.status).toBe(503);
      const discover = await fetch(s.base + '/compatibility');
      expect(discover.status).toBe(200);
      expect(
        ((await discover.json()) as { timelineWriteState: string })
          .timelineWriteState,
      ).toBe('CLOSED');
      expect(await rows()).toHaveLength(0);
    });
    test('retained witness mismatch refuses allocation without inventing trust or touching users', async () => {
      // A configured nonexistent minimum cannot be manufactured from app data.
      const bad = new IsolatedAuthority(
        f.authorityConfig(),
        'synthetic-m4b-tests',
        'wp1-runtime',
        new IsolatedHighWater(
          f.w.config('reader', randomUUID()),
          'synthetic-m4e-generation-tests',
        ),
      );
      try {
        await expect(
          new PrincipalAllocation(
            f.database(),
            bad,
            f.key,
            'isolated-wp1-only',
            { dataTimelineId: M4B_TIMELINE, generation: '1' },
          ).guest(randomUUID(), randomBytes(32).toString('hex')),
        ).rejects.toMatchObject({ code: 'HIGH_WATER_REQUIRED' });
      } finally {
        await bad.close();
      }
      expect(await rows()).toHaveLength(0);
    });
    test('wp1 pending CLOSE and OPEN recovery retain delivery fencing and witness ordering', async () => {
      const q = intent();
      const allocated = await allocator().guest(q.key, q.secret);
      const transactions = new IsolatedWriteTransactions(
        f.database(),
        f.authority(),
        'synthetic-m4b-tests',
        'wp1-runtime',
      );
      const stale = await transactions.admitAllocation();
      const app = f.database('operator');
      const recover = new IsolatedRecoveryOrchestrator(
        f.operator,
        app,
        'synthetic-m4d-recovery-tests',
        'wp1-runtime',
      );
      const close = await f.plan();
      await f.operator.begin(close);
      expect((await recover.runIntent(close.intentId)).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      expect((await f.operator.snapshot()).mode).toBe('CLOSED');
      const open = await f.resume.plan();
      await f.operator.resumeMutation(open, 'begin');
      expect((await recover.runIntent(open.intentId)).outcome).toBe(
        'VERIFIED_COMMITTED',
      );
      expect((await f.operator.snapshot()).mode).toBe('OPEN');
      await expect(
        transactions.run(stale, () => Promise.resolve('stale')),
      ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
      expect((await allocator().guest(q.key, q.secret)).user.id).toBe(
        allocated.user.id,
      );
    });
    test('runtime role cannot rewrite allocation history or use metadata operator access', async () => {
      await migrateInactiveRuntime(
        f.appMigrator,
        f.appConfig('migrator'),
        'isolated-wp1-only',
      );
      const a = allocator(),
        q = intent();
      await a.guest(q.key, q.secret);
      const c = await f.appClient();
      await expect(
        c.query('DELETE FROM lc_app.principal_allocations'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        c.query('UPDATE lc_app.principal_allocations SET user_id=$1', [
          '111111111111111111111111',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      const probe = await f.appClient('reference');
      await expect(
        c.query('SELECT lc_app.wp1_read_binding($1::jsonb)', [{}]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        probe.query('SELECT lc_app.m4c_apply_open($1::jsonb)', [{}]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        probe.query('SELECT request FROM lc_app.resume_adoptions'),
      ).rejects.toMatchObject({ code: '42501' });
      const before = await rows();
      await f.appRoot.query(
        'GRANT UPDATE ON lc_app.principal_allocations TO lc_app_runtime',
      );
      await expect(
        allocator().guest(randomUUID(), randomBytes(32).toString('hex')),
      ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
      expect(await rows()).toEqual(before);
      await expect(
        probe.query(
          'INSERT INTO lc_app.users(id,name,email,password_hash) VALUES($1,$2,$3,$4)',
          ['a'.repeat(24), 'denied', 'denied@example.invalid', 'denied'],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });
    test('media ALWAYS reference guards coexist with witness and allocation catalog', async () => {
      const id = randomUUID(),
        url = '/uploads/community/' + id + '.png';
      await f.appRoot.query(
        'INSERT INTO lc_app.media_reference_exclusions(object_id,public_url,operation_id,request) VALUES($1,$2,$3,$4)',
        [id, url, randomUUID(), {}],
      );
      const c = await f.appClient();
      await expect(
        c.query(
          'INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,image_url) VALUES($1,$2,$3,$4,$5)',
          ['a'.repeat(24), '111111111111111111111111', 'Synthetic', 'en', url],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      expect(
        (await allocator().guest(randomUUID(), randomBytes(32).toString('hex')))
          .user.isGuest,
      ).toBe(true);
    });
    test('cleanup is idempotent and invalid dependencies never initialize a fallback', async () => {
      const deps = f.dependencies();
      const r = await createInactiveRuntime(deps);
      await Promise.all([r.app.close(), r.app.close()]);
      expect(deps.database.metrics().closing).toBe(true);
      expect(deps.metadata.metrics().leased).toBe(0);
      const disabled = new ApplicationDatabase(applicationPgConfig({}));
      await expect(
        createInactiveRuntime({ ...f.dependencies(), database: disabled }),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      expect(disabled.metrics().total).toBe(0);
      await expect(
        createInactiveRuntime({
          ...f.dependencies(),
          metadata: f.database('operator'),
        }),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      await expect(
        createInactiveRuntime({ ...f.dependencies(), authority: f.reader }),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      await expect(
        createInactiveRuntime({ ...f.dependencies(), authority: f.operator }),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      expect(
        () =>
          new IsolatedAuthority(
            f.authorityConfig(),
            'synthetic-m4b-tests',
            'wp1-runtime',
            f.witness,
          ),
      ).toThrow('APPLICATION_PG_DISABLED');
    });
    test('independent Nest containers in one process cannot overwrite each other through Passport global state', async () => {
      const a = await createInactiveRuntime(f.dependencies());
      let b: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
      try {
        b = await createInactiveRuntime({
          ...f.dependencies(),
          key: randomBytes(64).toString('hex'),
        });
        const q = intent();
        const allocated = await request(a.app.getHttpServer())
          .post('/auth/guest')
          .set('X-Client-Protocol', '2')
          .set('X-Data-Timeline', M4B_TIMELINE)
          .set('X-Idempotency-Key', q.key)
          .set('X-Allocation-Token', q.secret)
          .send({})
          .expect(201);
        await request(a.app.getHttpServer())
          .get('/users/me')
          .auth(tokenFrom(allocated), { type: 'bearer' })
          .expect(200);
        await request(b.app.getHttpServer())
          .get('/users/me')
          .auth(tokenFrom(allocated), { type: 'bearer' })
          .expect(401);
        await request(a.app.getHttpServer())
          .get('/users/me')
          .auth(tokenFrom(allocated), { type: 'bearer' })
          .expect(200);
      } finally {
        await a.app.close();
        await b?.app.close();
      }
    });
    test('failed real authority initialization closes owned pools and creates no ready or fallback state', async () => {
      const deps = f.dependencies();
      const bad = new IsolatedAuthority(
        f.authorityConfig(),
        'synthetic-m4b-tests',
        'wp1-runtime',
        new IsolatedHighWater(
          f.w.config('reader', randomUUID()),
          'synthetic-m4e-generation-tests',
        ),
      );
      const result = createInactiveRuntime({ ...deps, authority: bad });
      await expect(result).rejects.toMatchObject({
        code: 'HIGH_WATER_REQUIRED',
      });
      expect(deps.database.metrics().closing).toBe(true);
      expect(deps.metadata.metrics().closing).toBe(true);
      expect(await rows()).toHaveLength(0);
    });
    test('pre-principal admission cannot be reused as an existing-owner capability even if the error is caught', async () => {
      const tx = new IsolatedWriteTransactions(
        f.database(),
        f.authority(),
        'synthetic-m4b-tests',
        'wp1-runtime',
      );
      await expect(
        tx.run(await tx.admitAllocation(), (handle) => {
          expect(() => tx.owner(handle)).toThrow();
          return Promise.resolve('invalid-success');
        }),
      ).rejects.toMatchObject({ category: 'ABORTED' });
      expect(await rows()).toHaveLength(0);
    });
    test('duplicate principal mapping is constrained and a caller cannot mutate captured allocation identity', async () => {
      const a = allocator(),
        input = body(),
        original = { ...input },
        q = intent();
      const pending = a.register(input, q.key, q.secret);
      input.email = 'changed@example.invalid';
      input.name = 'Changed';
      const user = await pending;
      expect(user.user.email).toBe(original.email);
      expect((await a.register(original, q.key, q.secret)).user.id).toBe(
        user.user.id,
      );
      const c = await f.appClient();
      await expect(
        c.query(
          'INSERT INTO lc_app.principal_allocations(tenant,kind,operation_id,recovery_sha256,request_sha256,user_id,data_timeline_id) VALUES($1,$2,$3,$4,$4,$5,$6)',
          [
            f.appIdentity.storageIdentity,
            'register',
            randomUUID(),
            'a'.repeat(64),
            user.user.id,
            M4B_TIMELINE,
          ],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      expect(await rows()).toHaveLength(1);
    });
  });
});
