import { randomBytes, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { AiContextService } from '../flashcards/services/ai-context.service';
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
import { SyntheticInference } from './synthetic-inference.test-support';
import { PronunciationService } from '../pronunciation/pronunciation.service';

jest.setTimeout(60000);
describe('M6-E actual Nest/public provider contracts, local inference SIMULATED ONLY', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    h: Awaited<ReturnType<typeof inactiveContractHttp>>,
    c: ReturnType<typeof createInactiveContractProviders>,
    key: string,
    jwt: JwtService,
    token: string;
  const headers = () => ({
    Authorization: token,
    'x-client-protocol': '2',
    'x-data-timeline': M4B_TIMELINE,
  });
  const http = () => request(h.app.getHttpServer() as Server);
  const speech = () =>
    http()
      .post('/pronunciation/assess')
      .set(headers())
      .field('targetText', 'Synthetic speech')
      .field('targetLanguage', 'en')
      .attach('audio', Buffer.from('synthetic audio bytes'), 'fixture.wav');
  const writing = {
    topic: 'Synthetic',
    text: 'Synthetic writing.',
    language: 'en',
    targetLanguage: 'en',
  };
  beforeEach(async () => {
    f = await createCoordinationFixture('synthetic-m6e-media-only');
    key = randomBytes(64).toString('base64');
    jwt = new JwtService({
      secret: key,
      signOptions: { expiresIn: '1h', algorithm: 'HS256' },
    });
    token = ['Bearer', jwt.sign({ sub: M4B_OWNER })].join(' ');
    c = createInactiveContractProviders(
      f.database(),
      f.reader,
      key,
      {
        confirmation: 'synthetic-m4h-tests',
        dataTimelineId: M4B_TIMELINE,
        generation: '1',
      },
      'm6e-media',
      f.database('operator'),
      'synthetic-m6d-inference-only',
    );
    h = await inactiveContractHttp(c, key);
  });
  afterEach(async () => {
    await h?.app.close();
    await f?.dispose();
  });
  test('public writing service validates/parses provider scores; no history or receipt writes', async () => {
    expect(h.module.get(SyntheticInference)).toBe(c.inference);
    expect(h.module.get(AiContextService)).toBeInstanceOf(AiContextService);
    const r = await http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send(writing)
      .expect(201);
    expect(r.body).toEqual({
      grammarScore: 80,
      vocabularyScore: 85,
      clarityScore: 90,
      overallScore: 85,
      corrections: [],
      feedback: 'Synthetic local evaluation',
      improvedVersion: writing.text,
    });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.chat_messages')).rowCount,
    ).toBe(0);
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.mutation_receipts'))
        .rowCount,
    ).toBe(0);
  });
  test('actual root, health and liveness contracts do not claim business readiness', async () => {
    expect((await http().get('/').expect(200)).text).toBe('Hello World!');
    expect((await http().get('/health').expect(200)).body).toMatchObject({
      status: 'ok',
    });
    expect((await http().get('/health/live').expect(200)).body).toEqual({
      status: 'ok',
    });
    const unavailable = await http().get('/health/ready').expect(503);
    expect(unavailable.headers['cache-control']).toBe('no-store');
    expect(unavailable.body).toMatchObject({
      status: 'not_ready',
      checks: { uploads: 'pending' },
    });
    await http().get('/compatibility').expect(404);
    await f.coordinator.close(await f.plan());
    await http().get('/health/live').expect(200);
    await http().get('/health/ready').expect(503);
  });
  test('actual pronunciation service parses local transcription and computes the score; no persistence', async () => {
    expect(c.inference!.pronunciationProvider).toBeInstanceOf(
      PronunciationService,
    );
    const r = await speech().expect(201);
    expect(r.body).toMatchObject({
      recognizedText: 'Synthetic speech',
      targetLanguage: 'en',
      pronunciationScore: 100,
      result: 'correct',
    });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.chat_messages')).rowCount,
    ).toBe(0);
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.mutation_receipts'))
        .rowCount,
    ).toBe(0);
  });
  test('pronunciation authentication, multipart DTO and protocol bounds remain enforced', async () => {
    await http().post('/pronunciation/assess').expect(401);
    await http()
      .post('/pronunciation/assess')
      .set(headers())
      .send({ targetText: 'x', targetLanguage: 'en' })
      .expect(400);
    await speech().field('userId', M4B_OTHER).expect(400);
    await http()
      .post('/pronunciation/assess')
      .set('Authorization', token)
      .field('targetText', 'Synthetic speech')
      .field('targetLanguage', 'en')
      .attach('audio', Buffer.from('synthetic'), 'fixture.wav')
      .expect(426);
  });
  test.each(['malformed', 'unavailable'] as const)(
    'pronunciation %s never becomes fabricated success',
    async (fault) => {
      c.inference!.setPronunciationFault(fault);
      const r = await speech().expect(fault === 'malformed' ? 502 : 503);
      expect(r.body).toMatchObject({
        code:
          fault === 'malformed'
            ? 'PROVIDER_INVALID_RESPONSE'
            : 'PROVIDER_UNAVAILABLE',
      });
    },
  );
  test('CLOSE during transcription suppresses the result without holding a database transaction', async () => {
    const hold = c.inference!.holdPronunciation();
    const result = speech().then((r) => r);
    try {
      await hold.entered;
      await f.coordinator.close(await f.plan());
      hold.release();
      expect((await result).status).toBe(503);
    } finally {
      hold.release();
    }
  });
  test('pronunciation timeout releases concurrency and a subsequent request recovers', async () => {
    c.inference!.setPronunciationDeadlineForTest(500);
    const hold = c.inference!.holdPronunciation();
    const result = speech().then((r) => r);
    try {
      await hold.entered;
      expect((await result).body).toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    } finally {
      hold.release();
    }
    await speech().expect(201);
  });
  test('pronunciation budget refusal preserves Retry-After', async () => {
    const release = c.inference!.controls.acquire([
      { name: 'pronunciation-owner-concurrency', identity: M4B_OWNER, max: 1 },
    ]);
    try {
      const r = await speech().expect(429);
      expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      release();
    }
  });
  test('a principal removed during transcription cannot receive a successful result', async () => {
    const hold = c.inference!.holdPronunciation();
    const result = speech().then((r) => r);
    try {
      await hold.entered;
      await f.appRoot.query('DELETE FROM lc_app.users WHERE id=$1', [
        M4B_OWNER,
      ]);
      hold.release();
      expect((await result).status).toBe(401);
    } finally {
      hold.release();
    }
  });
  test('failed composition releases already allocated provider controls', () => {
    const cleanup = jest.spyOn(SyntheticInference.prototype, 'onModuleDestroy');
    try {
      expect(() =>
        createInactiveContractProviders(
          f.database(),
          f.reader,
          'invalid',
          {
            confirmation: 'synthetic-m4h-tests',
            dataTimelineId: M4B_TIMELINE,
            generation: '1',
          },
          'm6e-media',
          f.database('operator'),
          'synthetic-m6d-inference-only',
        ),
      ).toThrow();
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      cleanup.mockRestore();
    }
  });
  test('guards, whitelist and protocol/store headers cannot be bypassed', async () => {
    await http().post('/ai-coach/writing-check').send(writing).expect(401);
    await http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send({ ...writing, userId: M4B_OTHER })
      .expect(400);
    await http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send({ ...writing, text: 'x'.repeat(1001) })
      .expect(400);
    await http()
      .post('/ai-coach/writing-check')
      .set('Authorization', token)
      .send(writing)
      .expect(426);
    await http()
      .post('/ai-coach/writing-check')
      .set({ ...headers(), 'x-data-timeline': randomUUID() })
      .send(writing)
      .expect(409);
  });
  test.each(['malformed', 'unavailable'] as const)(
    'actual provider %s classification reaches HTTP without fake success',
    async (fault) => {
      c.inference!.setWritingFault(fault);
      const r = await http()
        .post('/ai-coach/writing-check')
        .set(headers())
        .send(writing)
        .expect(502);
      expect((r.body as { code: string }).code).toBe(
        fault === 'malformed'
          ? 'PROVIDER_INVALID_RESPONSE'
          : 'PROVIDER_UNAVAILABLE',
      );
    },
  );
  test('CLOSE during inference suppresses a completed provider response without holding a WriteTx', async () => {
    const hold = c.inference!.holdWriting();
    const result = http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send(writing)
      .then((r) => r);
    try {
      await hold.entered;
      await f.coordinator.close(await f.plan());
      hold.release();
      const refused = await result;
      expect(refused.status).toBe(503);
      expect((refused.body as { code: string }).code).toBe('BACKEND_NOT_READY');
    } finally {
      hold.release();
    }
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.chat_messages')).rowCount,
    ).toBe(0);
  });
  test('real context service pipeline and local chat provider contract preserve PG replay', async () => {
    const input = {
        targetWord: 'synthetic',
        turkishTranslation: 'sentetik',
        targetLanguage: 'en',
      },
      id = randomUUID();
    const first = await http()
      .post('/flashcards')
      .set({ ...headers(), 'x-idempotency-key': id })
      .send(input)
      .expect(201);
    expect(
      (first.body as { aiContext: { sentences: string[] } }).aiContext
        .sentences,
    ).toEqual(['Synthetic en: synthetic / sentetik']);
    expect(
      (
        await http()
          .post('/flashcards')
          .set({ ...headers(), 'x-idempotency-key': id })
          .send(input)
          .expect(201)
      ).body,
    ).toEqual(first.body);
    const chat = await http()
      .post('/ai-coach/chat')
      .set({ ...headers(), 'x-idempotency-key': randomUUID() })
      .send({ message: 'Local', language: 'en', targetLanguage: 'en' })
      .expect(201);
    expect((chat.body as { reply: string }).reply).toBe('Synthetic: Local');
  });
  test('omitted-text image-free edits preserve text, revision and permanent replay', async () => {
    const created = await http()
      .post('/community/posts')
      .set({ ...headers(), 'x-idempotency-key': randomUUID() })
      .send({ learningLanguage: 'en', text: 'Kept' })
      .expect(201);
    const id = (created.body as { _id: string })._id,
      op = randomUUID();
    const result = await http()
      .put('/community/posts/' + id)
      .set({ ...headers(), 'x-idempotency-key': op })
      .send({ expectedRevision: 0 })
      .expect(200);
    expect(result.body).toMatchObject({ text: 'Kept', revision: 1 });
    expect(
      (
        await http()
          .put('/community/posts/' + id)
          .set({ ...headers(), 'x-idempotency-key': op })
          .send({ expectedRevision: 0 })
          .expect(200)
      ).body,
    ).toEqual(result.body);
  });
  test('the double never forwards a provider request outside its private local scope', async () => {
    await expect(
      fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/unexpected:generateContent',
      ),
    ).rejects.toThrow('EXTERNAL_INFERENCE_DISABLED');
    await expect(
      fetch('http://synthetic-pronunciation.invalid/transcribe'),
    ).rejects.toThrow('EXTERNAL_INFERENCE_DISABLED');
  });
  test('every composition rechecks disposable mode before allocating resources', () => {
    const previous = process.env.APPLICATION_PG_DISPOSABLE;
    const timer = jest.spyOn(globalThis, 'setInterval');
    process.env.APPLICATION_PG_DISPOSABLE = 'false';
    try {
      expect(
        () => new SyntheticInference((id) => Promise.resolve({ id })),
      ).toThrow('SYNTHETIC_INFERENCE_DISABLED');
      expect(timer).not.toHaveBeenCalled();
    } finally {
      timer.mockRestore();
      if (previous === undefined) delete process.env.APPLICATION_PG_DISPOSABLE;
      else process.env.APPLICATION_PG_DISPOSABLE = previous;
    }
  });
  test.each(['card', 'chat'] as const)(
    'provider budget refusal retains 429 and rolls back %s state',
    async (kind) => {
      const releases = Array.from({ length: 8 }, () =>
        c.inference!.controls.acquire([
          { name: 'ai-process-concurrency', identity: 'process', max: 8 },
        ]),
      );
      try {
        const r = await http()
          .post(kind === 'card' ? '/flashcards' : '/ai-coach/chat')
          .set({ ...headers(), 'x-idempotency-key': randomUUID() })
          .send(
            kind === 'card'
              ? {
                  targetWord: 'budget',
                  turkishTranslation: 'butce',
                  targetLanguage: 'en',
                }
              : { message: 'budget', language: 'en', targetLanguage: 'en' },
          )
          .expect(429);
        expect((r.body as { code: string }).code).toBe('RATE_LIMITED');
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
        for (const table of [
          'flashcards',
          'flashcard_operations',
          'chat_messages',
          'chat_barriers',
          'mutation_receipts',
        ])
          expect(
            (await f.appRoot.query('SELECT 1 FROM lc_app.' + table)).rowCount,
          ).toBe(0);
      } finally {
        for (const release of releases) release();
      }
    },
  );
  test('a bounded provider timeout releases budget and a later request recovers', async () => {
    c.inference!.setWritingDeadlineForTest(500);
    const hold = c.inference!.holdWriting();
    const result = http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send(writing)
      .then((r) => r);
    try {
      await hold.entered;
      const refused = await result;
      expect(refused.status).toBe(503);
      expect((refused.body as { code: string }).code).toBe('PROVIDER_TIMEOUT');
    } finally {
      hold.release();
    }
    await http()
      .post('/ai-coach/writing-check')
      .set(headers())
      .send(writing)
      .expect(201);
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.mutation_receipts'))
        .rowCount,
    ).toBe(0);
  });
});
