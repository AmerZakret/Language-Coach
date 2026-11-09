import { randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import type { Server } from 'node:http';
import {
  createCoordinationFixture,
  M4B_OWNER,
  M4B_TIMELINE,
  M4B_OTHER,
} from './coordination-test-support';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';
import { serviceAdaptersHttp } from './service-adapters-http.test-support';
import { createResumeFixture } from './resume-test-support';
import { mediaFixture } from './media-recovery.test-support';
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';
import type { IsolatedAuthority } from './isolated-authority';
import { createGenerationFixture } from './generation-test-support';
import type { FlashcardMutation } from './flashcards.repositories';

jest.setTimeout(60000);
describe('M4-H real authenticated inactive adapters', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>;
  let adapters: ReturnType<typeof createIsolatedServiceAdapters>;
  let key: string, jwt: JwtService, owner: string, other: string;
  const cardInput = {
    targetWord: 'word',
    turkishTranslation: 'kelime',
    targetLanguage: 'en',
  };
  beforeEach(async () => {
    f = await createCoordinationFixture();
    key = randomBytes(64).toString('base64');
    jwt = new JwtService({
      secret: key,
      signOptions: { algorithm: 'HS256', expiresIn: '1h' },
    });
    owner = 'Bearer ' + jwt.sign({ sub: M4B_OWNER });
    other = 'Bearer ' + jwt.sign({ sub: M4B_OTHER });
    adapters = createIsolatedServiceAdapters(f.database(), f.reader, key, {
      confirmation: 'synthetic-m4h-tests',
      dataTimelineId: M4B_TIMELINE,
      generation: '1',
    });
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('SELF-REVIEW: capture mutable DTO values before asynchronous authentication', async () => {
    const patch = { name: 'entry-value' };
    const pending = adapters.updateProfile(owner, patch);
    patch.name = 'substituted-after-entry';
    expect((await pending).name).toBe('entry-value');
  });
  test('real Nest guard/strategy -> adapter -> independent authority -> PG profile and chat receipts', async () => {
    const app = await serviceAdaptersHttp(adapters, f.repositories, key);
    try {
      const http = request(app.getHttpServer() as Server);
      await http
        .post('/inactive-m4h/profile')
        .send({ name: 'bad' })
        .expect(401);
      await http
        .post('/inactive-m4h/profile')
        .set('Authorization', owner)
        .send({ name: 'HTTP owner', userId: M4B_OTHER })
        .expect(400);
      const profile = await http
        .post('/inactive-m4h/profile')
        .set('Authorization', owner)
        .send({ name: 'HTTP owner' })
        .expect(201);
      expect(profile.body).toMatchObject({ id: M4B_OWNER, name: 'HTTP owner' });
      expect(profile.body).not.toHaveProperty('passwordHash');
      const send = () =>
        http
          .post('/inactive-m4h/chat')
          .set('Authorization', owner)
          .set('x-idempotency-key', 'http-chat')
          .send({ message: 'hello', language: 'en' })
          .expect(201);
      expect((await send()).body).toEqual((await send()).body);
      expect(adapters.providerEvidence().replyCalls).toBe(1);
      expect((await adapters.me(other)).name).toBe('Two');
    } finally {
      await app.close();
    }
  });
  test('HS256 signature/expiry/subject hardening rejects before provider execution', async () => {
    const bad = [
      '',
      'Bearer bad',
      'Bearer ' + jwt.sign({ sub: M4B_OWNER }, { algorithm: 'HS384' }),
      'Bearer ' +
        new JwtService({ secret: randomBytes(64).toString('base64') }).sign({
          sub: M4B_OWNER,
        }),
      'Bearer ' + jwt.sign({ sub: M4B_OWNER }, { expiresIn: -1 }),
      ...[undefined, null, 1, {}, 'bad', 'ffffffffffffffffffffffff'].map(
        (sub) => 'Bearer ' + jwt.sign({ sub }),
      ),
    ];
    for (const token of bad)
      await expect(
        adapters.sendMessage(
          token,
          { message: 'denied', language: 'en' },
          'denied',
        ),
      ).rejects.toMatchObject({ status: 401 });
    expect(adapters.providerEvidence().replyCalls).toBe(0);
  });
  test('public profile excludes credentials and accepts existing ObjectId case semantics', async () => {
    const profile = await adapters.me(
      'Bearer ' + jwt.sign({ sub: M4B_OWNER.toUpperCase() }),
    );
    expect(profile).not.toHaveProperty('passwordHash');
    expect(profile.id).toBe(M4B_OWNER);
  });
  test('SELF-REVIEW: preserve the existing Bearer scheme and whitespace parsing', async () => {
    for (const prefix of ['bearer ', 'BEARER\t', ' Bearer  ']) {
      expect(
        (await adapters.me(prefix + jwt.sign({ sub: M4B_OWNER }))).id,
      ).toBe(M4B_OWNER);
    }
  });
  test('complete/reset cross-domain flow, concurrency and keyed reset recovery', async () => {
    await adapters.updateProfile(owner, {
      name: 'Learner',
      targetLanguage: 'English',
    });
    await Promise.all([
      adapters.completeLesson(owner, {
        lessonId: 'fixture-en-one',
        score: 80,
        progressEpoch: 0,
      }),
      adapters.completeLesson(owner, {
        lessonId: 'fixture-en-one',
        score: 90,
        progressEpoch: 0,
      }),
    ]);
    expect((await adapters.me(owner)).totalXp).toBe(10);
    const reset = await adapters.resetProgress(owner, 0, 'reset-one');
    expect(await adapters.resetProgress(owner, 0, 'reset-one')).toEqual(reset);
    expect(await adapters.getResetReceipt(owner, 0, 'reset-one')).toBeDefined();
    await expect(
      adapters.completeLesson(owner, {
        lessonId: 'fixture-en-one',
        score: 80,
        progressEpoch: 0,
      }),
    ).rejects.toBeDefined();
    expect((await adapters.me(owner)).totalXp).toBe(0);
  });
  test('flashcard provider create/update/review/delete and permanent operation replay', async () => {
    const created = await adapters.flashcard(
      owner,
      { type: 'create-flashcard', input: cardInput },
      'card-create',
    );
    expect(
      await adapters.flashcard(
        owner,
        { type: 'create-flashcard', input: cardInput },
        'card-create',
      ),
    ).toEqual(created);
    const id = (created as { _id: string })._id;
    await adapters.flashcard(
      owner,
      { type: 'update-flashcard', id, input: { note: 'note' } },
      'card-update',
    );
    await Promise.all([
      adapters.flashcard(
        owner,
        { type: 'review-flashcard', id, score: 5 },
        'review',
      ),
      adapters.flashcard(
        owner,
        { type: 'review-flashcard', id, score: 5 },
        'review',
      ),
    ]);
    await expect(
      adapters.flashcard(
        other,
        { type: 'delete-flashcard', id },
        'cross-owner',
      ),
    ).rejects.toMatchObject({ code: 'FLASHCARD_FORBIDDEN' });
    await adapters.flashcard(owner, { type: 'delete-flashcard', id }, 'delete');
    expect(
      await adapters.flashcard(
        owner,
        { type: 'create-flashcard', input: cardInput },
        'card-create',
      ),
    ).toEqual({ _id: id });
    expect(adapters.providerEvidence().contextCalls).toBe(2);
  });
  test('chat barrier/pair/frozen result, clear replay preserves subsequent send', async () => {
    const input = { message: 'hello', language: 'en' as const };
    const result = await adapters.sendMessage(owner, input, 'send');
    await adapters.clearHistory(owner, 'en', 'clear');
    await adapters.sendMessage(owner, { ...input, message: 'later' }, 'later');
    expect(await adapters.sendMessage(owner, input, 'send')).toEqual(result);
    await adapters.clearHistory(owner, 'en', 'clear');
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.chat_messages',
        )
      ).rows[0].n,
    ).toBe(2);
    expect(adapters.providerEvidence().replyCalls).toBe(2);
  });
  test('community principal-derived author, reactions, owner rejection and frozen delete replay', async () => {
    const created = (await adapters.community(
      owner,
      { type: 'community-create', learningLanguage: 'en', text: 'hello' },
      'post',
    )) as { _id: string };
    await adapters.community(
      other,
      { type: 'community-reaction', id: created._id, liked: true },
      'like',
    );
    await expect(
      adapters.community(
        other,
        { type: 'community-delete', id: created._id, expectedRevision: 0 },
        'delete-other',
      ),
    ).rejects.toBeDefined();
    const result = await adapters.community(
      owner,
      { type: 'community-delete', id: created._id, expectedRevision: 0 },
      'delete',
    );
    expect(
      await adapters.community(
        owner,
        { type: 'community-delete', id: created._id, expectedRevision: 0 },
        'delete',
      ),
    ).toEqual(result);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_likes',
        )
      ).rows[0].n,
    ).toBe(0);
  });
  test('receipt insertion failure rolls back provider chat pair and barrier; bounded fresh retry', async () => {
    await f.appRoot.query<{ n: number }>(
      "CREATE FUNCTION public.synthetic_fail() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''synthetic-failure''; END'; CREATE TRIGGER synthetic_fail BEFORE INSERT ON lc_app.mutation_receipts FOR EACH ROW EXECUTE FUNCTION public.synthetic_fail()",
    );
    await expect(
      adapters.sendMessage(
        owner,
        { message: 'rollback', language: 'en' },
        'fail',
      ),
    ).rejects.toBeDefined();
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.chat_messages',
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.chat_barriers',
        )
      ).rows[0].n,
    ).toBe(0);
    await f.appRoot.query<{ n: number }>(
      'DROP TRIGGER synthetic_fail ON lc_app.mutation_receipts; DROP FUNCTION public.synthetic_fail()',
    );
    await adapters.sendMessage(
      owner,
      { message: 'rollback', language: 'en' },
      'fail',
    );
  });
  test('CLOSE rejects authenticated provider writes before any synthetic effect', async () => {
    await f.coordinator.close(await f.plan());
    await expect(
      adapters.sendMessage(owner, { message: 'late', language: 'en' }, 'late'),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    expect(adapters.providerEvidence().replyCalls).toBe(0);
  });
  test('same-lineage OPEN/adoption permits fresh authenticated service admission', async () => {
    const g = await createResumeFixture();
    try {
      const a = createIsolatedServiceAdapters(
        g.database(),
        g.reader,
        key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'm4c-resume',
      );
      await expect(a.me(owner)).rejects.toBeDefined();
      await g.resume.open(await g.resume.plan());
      expect((await a.me(owner)).id).toBe(M4B_OWNER);
      await a.sendMessage(
        owner,
        { message: 'resumed', language: 'en' },
        'resumed',
      );
    } finally {
      await g.dispose();
    }
  });
  test('app COMMIT lost reply remains unknown; restart composition replays without provider', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit');
    const port = await proxy.listen();
    try {
      const a = createIsolatedServiceAdapters(
        f.database('runtime', port),
        f.reader,
        key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
      );
      proxy.arm();
      await expect(
        a.sendMessage(owner, { message: 'lost reply', language: 'en' }, 'lost'),
      ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
      await proxy.reached;
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM lc_app.mutation_receipts',
            )
          ).rows[0].n === 1,
      );
      const restarted = createIsolatedServiceAdapters(
        f.database(),
        f.reader,
        key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
      );
      expect(
        await restarted.sendMessage(
          owner,
          { message: 'lost reply', language: 'en' },
          'lost',
        ),
      ).toHaveProperty('saved', true);
      expect(restarted.providerEvidence().replyCalls).toBe(0);
    } finally {
      await proxy.close();
    }
  });
  test('authority/app disconnects deny provider execution', async () => {
    const db = f.database();
    await db.close();
    const a = createIsolatedServiceAdapters(db, f.reader, key, {
      confirmation: 'synthetic-m4h-tests',
      dataTimelineId: M4B_TIMELINE,
      generation: '1',
    });
    await expect(
      a.sendMessage(owner, { message: 'closed app', language: 'en' }, 'closed'),
    ).rejects.toBeDefined();
    expect(a.providerEvidence().replyCalls).toBe(0);
    await f.reader.close();
    await expect(
      adapters.sendMessage(
        owner,
        { message: 'closed authority', language: 'en' },
        'closed',
      ),
    ).rejects.toBeDefined();
    expect(adapters.providerEvidence().replyCalls).toBe(0);
  });
  test('owner-bound durable media intent/recovery denies cross-user access and all actuation', async () => {
    const m = await mediaFixture(f);
    // C2 create intent is already durable before any synthetic object exists.
    expect(
      (await adapters.inspectMedia(owner, m.id, m.observation, f.operator))
        .status,
    ).not.toBe('COMPLETE');
    await expect(
      adapters.inspectMedia(other, m.id, m.observation, f.operator),
    ).rejects.toMatchObject({ status: 401 });
    await m.store();
    await m.link();
    await m.settle();
    await m.reference();
    const result = await adapters.inspectMedia(
      owner,
      m.id,
      m.observation,
      f.operator,
    );
    expect(result).toMatchObject({
      status: 'COMPLETE',
      deletionAuthorized: false,
      authorityCompletionAuthorized: false,
    });
    expect(m.storage.removeCalls).toBe(0);
    expect(() => adapters.deleteMedia()).toThrow();
    expect(() => adapters.uploadMedia()).toThrow();
  });
  test('unbranded media authority callbacks cannot run', async () => {
    let calls = 0;
    const fake = {
      snapshot: () => {
        calls++;
        return f.reader.snapshot();
      },
    } as unknown as IsolatedAuthority;
    await expect(
      adapters.inspectMedia(
        owner,
        '11111111-1111-4111-8111-111111111111',
        {
          scope: 'synthetic-version-only',
          objectId: '11111111-1111-4111-8111-111111111111',
          storageIdentity: 'synthetic',
          key: 'key',
          version: null,
          sha256: null,
          bytes: null,
          contentType: null,
          state: 'UNKNOWN',
        },
        fake,
      ),
    ).rejects.toBeDefined();
    expect(calls).toBe(0);
  });
  test('unsupported allocation/install and missing operation keys never succeed', async () => {
    expect(() =>
      createIsolatedServiceAdapters(f.database(), f.reader, key),
    ).toThrow();
    for (const method of [adapters.register, adapters.guest, adapters.install])
      expect(() => method()).toThrow();
    await expect(
      adapters.sendMessage(
        owner,
        { message: 'missing key', language: 'en' },
        undefined as unknown as string,
      ),
    ).rejects.toBeDefined();
    expect(adapters.providerEvidence().replyCalls).toBe(0);
  });
  test('hostile ownership/generation fields and accessors fail before providers', async () => {
    let reads = 0;
    const input = {
      get message() {
        reads++;
        return 'getter';
      },
      language: 'en' as const,
    };
    await expect(
      adapters.sendMessage(owner, input, 'getter'),
    ).rejects.toBeDefined();
    expect(reads).toBe(0);
    await expect(
      adapters.flashcard(
        owner,
        {
          type: 'create-flashcard',
          input: cardInput,
          generation: '2',
          owner: M4B_OTHER,
        } as unknown as FlashcardMutation,
        'forged',
      ),
    ).rejects.toBeDefined();
    expect(adapters.providerEvidence()).toMatchObject({
      contextCalls: 0,
      replyCalls: 0,
    });
  });
  test('explicit generation/timeline configuration is mandatory and never silently adopts current authority', async () => {
    for (const generation of ['', '0', '01', '-1', '9007199254740991']) {
      expect(() =>
        createIsolatedServiceAdapters(f.database(), f.reader, key, {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation,
        }),
      ).toThrow();
    }
    const stale = createIsolatedServiceAdapters(f.database(), f.reader, key, {
      confirmation: 'synthetic-m4h-tests',
      dataTimelineId: M4B_TIMELINE,
      generation: '2',
    });
    await expect(
      stale.sendMessage(
        owner,
        { message: 'wrong generation', language: 'en' },
        'wrong-generation',
      ),
    ).rejects.toBeDefined();
    expect(stale.providerEvidence().replyCalls).toBe(0);
  });
  test('concurrent completion/reset serializes under one owner and epoch', async () => {
    const results = await Promise.allSettled([
      adapters.completeLesson(owner, {
        lessonId: 'fixture-en-one',
        score: 80,
        progressEpoch: 0,
      }),
      adapters.resetProgress(owner, 0, 'racing-reset'),
    ]);
    expect(results[1].status).toBe('fulfilled');
    const row = await f.appRoot.query<{
      progress_epoch: string;
      total_xp: string;
    }>('SELECT progress_epoch,total_xp FROM lc_app.users WHERE id=$1', [
      M4B_OWNER,
    ]);
    expect(row.rows[0]).toEqual({ progress_epoch: '1', total_xp: '0' });
  });
  test('generation mismatch rejects synthetic providers with witnessed authority', async () => {
    const g = await createGenerationFixture();
    try {
      await g.coordinator.control(await g.resume.plan());
      const a = createIsolatedServiceAdapters(
        g.database(),
        g.reader,
        key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'm4e-generation',
      );
      await a.sendMessage(
        owner,
        { message: 'before seal', language: 'en' },
        'before',
      );
      await g.coordinator.control(await g.plan());
      await g.allocateFixture();
      await expect(
        a.sendMessage(owner, { message: 'stale', language: 'en' }, 'stale'),
      ).rejects.toBeDefined();
      expect(a.providerEvidence().replyCalls).toBe(1);
    } finally {
      await g.dispose();
    }
  });
  test('interrupted synthetic delete retains UNKNOWN journal across adapter restart; observers never dispatch', async () => {
    const m = await mediaFixture(f);
    await m.store();
    await m.link();
    await m.settle();
    const deletion = await m.beginDelete();
    await m.c.query('SELECT timeline_authority.object_claim_delete($1,$2)', [
      m.id,
      deletion.p,
    ]);
    m.storage.removeCurrent(m.key); // Fixture action only; its result is deliberately lost.
    const a = createIsolatedServiceAdapters(f.database(), f.reader, key, {
      confirmation: 'synthetic-m4h-tests',
      dataTimelineId: M4B_TIMELINE,
      generation: '1',
    });
    const results = [
      await adapters.inspectMedia(owner, m.id, m.observation, f.operator),
      await a.inspectMedia(owner, m.id, m.observation, f.operator),
    ];
    for (const result of results)
      expect(result).toMatchObject({
        status: 'UNKNOWN',
        deletionAuthorized: false,
        authorityCompletionAuthorized: false,
      });
    expect(m.storage.removeCalls).toBe(1);
    expect((await f.operator.mediaEvidence(m.id))?.delete_operation).toBe(
      deletion.operation,
    );
  });
  test('another genuine authority/store cannot be substituted for media recovery', async () => {
    const m = await mediaFixture(f);
    await m.store();
    await m.link();
    await m.settle();
    const g = await createCoordinationFixture();
    try {
      await expect(
        adapters.inspectMedia(owner, m.id, m.observation, g.operator),
      ).rejects.toMatchObject({ category: 'DISABLED' });
      expect(m.storage.removeCalls).toBe(0);
    } finally {
      await g.dispose();
    }
  });
});
