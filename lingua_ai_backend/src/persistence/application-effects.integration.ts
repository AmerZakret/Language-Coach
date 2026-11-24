import { createGenerationFixture } from './generation-test-support';
import { migrateInactiveRuntime } from './inactive-runtime-migrations';
import { loadEffectsRuntime } from './effects-runtime-migrations';
import { loadEffectsAuthority } from './effects-authority-migrations';
import { coordinationCatalogDigest } from './coordination-migrations';
import { createEffectsFixture } from './effects-runtime.test-support';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { repositoryQuery } from './repository-scope';
import { EffectsMedia, type StoredImage } from './effects-media';
import type { ObjectConfig } from '../community/object-storage';
import { S3ObjectStorage, objectKey } from '../community/object-storage';
import sharp from 'sharp';
import request from 'supertest';
import { createInactiveRuntime } from './inactive-runtime';
import { M4B_TIMELINE } from './coordination-test-support';
import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import {
  stopCoordinationWorker,
  CommitBoundaryProxy,
} from './coordination-fault.test-support';
import { ApplicationDatabase } from './application-database';
import { EffectJournal } from './effect-journal';
import { JwtService } from '@nestjs/jwt';
import { inactiveJwtScope } from './inactive-runtime-contract';
import {
  EffectsInference,
  type GeminiEffectConfiguration,
} from './effects-inference';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';
import { ProviderBudget } from '../security/provider-budget';

jest.setTimeout(60000);
const geminiTestConfig: GeminiEffectConfiguration = {
  provider: 'gemini',
  model: 'gemini-3.1-flash-lite',
  apiKey: randomBytes(24).toString('hex'),
  timeoutMs: 1000,
  maxOutputTokens: 512,
};
async function loseReceiptInSyntheticRestore(
  f: Awaited<ReturnType<typeof createEffectsFixture>>,
  table: 'card' | 'mutation',
  key: string,
) {
  // Privileged corruption drill on a new disposable fixture only. Local role
  // setting resets at commit/rollback; the catalog and runtime grants stay intact.
  await f.appRoot.query('BEGIN');
  try {
    await f.appRoot.query("SET LOCAL session_replication_role='replica'");
    const removed = await f.appRoot.query(
      table === 'card'
        ? 'DELETE FROM lc_app.flashcard_operations WHERE operation_id=$1'
        : 'DELETE FROM lc_app.mutation_receipts WHERE operation_id=$1',
      [key],
    );
    expect(removed.rowCount).toBe(1);
    await f.appRoot.query('COMMIT');
  } catch (error) {
    await f.appRoot.query('ROLLBACK');
    throw error;
  }
}
describe('WP2 Gemini durable text effects (REAL PostgreSQL; SIMULATED provider transport)', () => {
  test('a dispatched Gemini operation with no authoritative intent remains pending and never redispatches', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    const transport = jest.fn(() =>
      Promise.resolve(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      grammarScore: 90,
                      vocabularyScore: 90,
                      clarityScore: 90,
                      overallScore: 90,
                      corrections: [],
                      feedback: 'Synthetic',
                      improvedVersion: 'I learn.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      ),
    );
    global.fetch = transport;
    const journal = f.journal(),
      e = new EffectsInference(journal, geminiTestConfig, 'isolated-wp2-only');
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = ['Bearer', a.access_token].join(' '),
        key = randomUUID(),
        input = {
          topic: 'Learning',
          text: 'I learn.',
          language: 'en',
          targetLanguage: 'en',
        };
      const operation = await journal.prepare(bearer, 'writing', key, input, {
        input,
        model: geminiTestConfig.model,
      });
      expect((await journal.claim(bearer, operation.id)).claimed).toBe(true);
      await expect(e.writing(bearer, key, input)).rejects.toMatchObject({
        response: { code: 'EFFECT_OUTCOME_PENDING' },
      });
      expect(transport).not.toHaveBeenCalled();
      expect(
        (await journal.observe(bearer, 'writing', key, input))?.state,
      ).toBe('DISPATCHED');
      expect(
        (
          await f.authorityRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM timeline_authority.file_effects',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      global.fetch = native;
      e.close();
      await f.dispose();
    }
  });
  test('completed chat/card journals with missing domain receipts fail closed after a partial restore', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    const fetch = jest.fn(
      (_url: string | URL | Request, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? init.body : '';
        const value = body.includes('mnemonic')
          ? { sentences: ['Synthetic apple'], mnemonic: 'Synthetic' }
          : { reply: 'Synthetic reply', correction: 'Hello' };
        return Promise.resolve(
          Response.json({
            candidates: [
              { content: { parts: [{ text: JSON.stringify(value) }] } },
            ],
          }),
        );
      },
    );
    global.fetch = fetch;
    const e = new EffectsInference(
      f.journal(),
      geminiTestConfig,
      'isolated-wp2-only',
    );
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token;
      const cardKey = randomUUID(),
        cardInput = {
          type: 'create-flashcard' as const,
          input: {
            targetWord: 'apple',
            turkishTranslation: 'elma',
            targetLanguage: 'en',
          },
        };
      await e.flashcard(bearer, cardKey, cardInput);
      const chatKey = randomUUID(),
        chatInput = {
          message: 'Hello',
          language: 'en' as const,
          targetLanguage: 'en',
        };
      await e.chat(bearer, chatKey, chatInput);
      const commands = createIsolatedServiceAdapters(
        f.database(),
        f.authority(),
        f.key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'wp2-runtime',
      );
      await commands.clearHistory(bearer, 'en', randomUUID());
      const cardsBefore = (
        await f.appRoot.query(
          'SELECT * FROM lc_app.flashcards WHERE user_id=$1',
          [a.user.id],
        )
      ).rows as unknown[];
      await loseReceiptInSyntheticRestore(f, 'card', cardKey);
      await loseReceiptInSyntheticRestore(f, 'mutation', chatKey);
      await expect(
        e.flashcard(bearer, cardKey, cardInput),
      ).rejects.toMatchObject({
        code: 'EFFECT_RECEIPT_INCONSISTENT',
        status: 503,
      });
      await expect(e.chat(bearer, chatKey, chatInput)).rejects.toMatchObject({
        code: 'EFFECT_RECEIPT_INCONSISTENT',
        status: 503,
      });
      expect(
        (
          await f.appRoot.query(
            'SELECT * FROM lc_app.flashcards WHERE user_id=$1',
            [a.user.id],
          )
        ).rows as unknown[],
      ).toEqual(cardsBefore);
      expect(
        (
          await f.appRoot.query(
            'SELECT count(*)::int n FROM lc_app.chat_messages WHERE user_id=$1',
            [a.user.id],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = native;
      e.close();
      await f.dispose();
    }
  });
  test('a completed card update replays its tombstone after deletion without model I/O', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    const fetch = jest.fn(() =>
      Promise.resolve(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '{"sentences":["A synthetic apple."],"mnemonic":"Synthetic"}',
                  },
                ],
              },
            },
          ],
        }),
      ),
    );
    global.fetch = fetch;
    const engines: EffectsInference[] = [],
      engine = () => {
        const e = new EffectsInference(
          f.journal(),
          geminiTestConfig,
          'isolated-wp2-only',
        );
        engines.push(e);
        return e;
      };
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token;
      const createKey = randomUUID(),
        create = {
          type: 'create-flashcard' as const,
          input: {
            targetWord: 'apple',
            turkishTranslation: 'elma',
            targetLanguage: 'en',
          },
        };
      const card = await engine().flashcard(bearer, createKey, create),
        id = (card as { _id: string })._id,
        updateKey = randomUUID(),
        update = {
          type: 'update-flashcard' as const,
          id,
          input: { note: 'Updated' },
        };
      await engine().flashcard(bearer, updateKey, update);
      const commands = createIsolatedServiceAdapters(
        f.database(),
        f.authority(),
        f.key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'wp2-runtime',
      );
      await commands.flashcard(
        bearer,
        { type: 'delete-flashcard', id },
        randomUUID(),
      );
      expect(await engine().flashcard(bearer, updateKey, update)).toEqual({
        _id: id,
      });
      expect(await engine().flashcard(bearer, createKey, create)).toEqual({
        _id: id,
      });
      await expect(
        engine().flashcard(bearer, updateKey, {
          ...update,
          input: { note: 'Changed intent' },
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        (
          await f.appRoot.query(
            'SELECT count(*)::int n FROM lc_app.flashcards WHERE id=$1',
            [id],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
    } finally {
      global.fetch = native;
      engines.forEach((e) => e.close());
      await f.dispose();
    }
  });
  test('a prepared card request cannot dispatch after its resource changed or disappeared', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    const fetch = jest.fn(() =>
      Promise.resolve(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '{"sentences":["A synthetic apple."],"mnemonic":"Synthetic"}',
                  },
                ],
              },
            },
          ],
        }),
      ),
    );
    global.fetch = fetch;
    const e = new EffectsInference(
        f.journal(),
        geminiTestConfig,
        'isolated-wp2-only',
      ),
      retry = new EffectsInference(
        f.journal(),
        geminiTestConfig,
        'isolated-wp2-only',
      );
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token;
      const card = await e.flashcard(bearer, randomUUID(), {
          type: 'create-flashcard',
          input: {
            targetWord: 'apple',
            turkishTranslation: 'elma',
            targetLanguage: 'en',
          },
        }),
        id = (card as { _id: string })._id;
      const budget = (e as unknown as { budget: ProviderBudget }).budget;
      for (let i = 0; i < 4; i++)
        await budget.context.run(
          {
            owner: f.appIdentity.storageIdentity + ':' + a.user.id,
            ip: 'isolated-wp2',
            guest: true,
          },
          () => budget.run('chat', () => Promise.resolve()),
        );
      const key = randomUUID(),
        update = {
          type: 'update-flashcard' as const,
          id,
          input: { note: 'Stale' },
        };
      await expect(e.flashcard(bearer, key, update)).rejects.toMatchObject({
        status: 429,
      });
      const commands = createIsolatedServiceAdapters(
        f.database(),
        f.authority(),
        f.key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'wp2-runtime',
      );
      await commands.flashcard(
        bearer,
        { type: 'delete-flashcard', id },
        randomUUID(),
      );
      await expect(retry.flashcard(bearer, key, update)).rejects.toMatchObject({
        code: 'EFFECT_INPUT_CHANGED',
        status: 409,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        (
          await f.appRoot.query(
            'SELECT state FROM lc_app.wp2_effect_operations WHERE operation_id=$1',
            [key],
          )
        ).rows,
      ).toEqual([{ state: 'PREPARED' }]);
    } finally {
      global.fetch = native;
      e.close();
      retry.close();
      await f.dispose();
    }
  });
  test('a local guest/provider quota rejection occurs before dispatch or authority admission', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    const fetch = jest.fn(() =>
      Promise.reject(new Error('UNEXPECTED_PROVIDER_DISPATCH')),
    );
    global.fetch = fetch;
    const e = new EffectsInference(
      f.journal(),
      geminiTestConfig,
      'isolated-wp2-only',
    );
    try {
      const a = await f
        .allocator()
        .guest(randomUUID(), randomBytes(32).toString('hex'));
      const budget = (e as unknown as { budget: ProviderBudget }).budget;
      for (let i = 0; i < 5; i++)
        await budget.context.run(
          {
            owner: f.appIdentity.storageIdentity + ':' + a.user.id,
            ip: 'isolated-wp2',
            guest: true,
          },
          () => budget.run('writing', () => Promise.resolve()),
        );
      await expect(
        e.writing('Bearer ' + a.access_token, randomUUID(), {
          topic: 'Learning',
          text: 'I learn.',
          language: 'en',
          targetLanguage: 'en',
        }),
      ).rejects.toMatchObject({ status: 429 });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        (
          await f.appRoot.query(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual([{ state: 'PREPARED' }]);
      expect(
        (
          await f.authorityRoot.query(
            'SELECT count(*)::int n FROM timeline_authority.file_effects',
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
    } finally {
      global.fetch = native;
      e.close();
      await f.dispose();
    }
  });
  test('independent inference processes dispatch once and a fresh process replays the durable completion', async () => {
    const f = await createEffectsFixture(),
      children: ChildProcess[] = [];
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        key = randomUUID(),
        base = processInput(f, bearer);
      const one = worker({
          ...base,
          action: 'prepare',
          inference: true,
          operation: key,
          hold: true,
        }),
        two = worker({
          ...base,
          action: 'prepare',
          inference: true,
          operation: key,
        });
      children.push(one.child, two.child);
      await Promise.all([one.wait('READY'), two.wait('READY')]);
      one.child.send('GO');
      await one.wait('PROVIDER_DISPATCH');
      two.child.send('GO');
      expect((await two.wait('DENIED')).event).toBe('DENIED');
      one.child.send('CONTINUE');
      expect((await one.wait('RESULT')).value?.id).toBe(key);
      const retry = worker({
        ...base,
        action: 'prepare',
        inference: true,
        operation: key,
      });
      children.push(retry.child);
      await retry.wait('READY');
      retry.child.send('GO');
      expect((await retry.wait('RESULT')).value?.id).toBe(key);
      const rows = await f.authorityRoot.query<{ n: number }>(
        'SELECT count(*)::int n FROM timeline_authority.wp2_inference_intents',
      );
      expect(rows.rows[0].n).toBe(1);
      expect(
        (
          await f.appRoot.query(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual([{ state: 'COMPLETE' }]);
    } finally {
      await Promise.all(children.map((c) => stopCoordinationWorker(c)));
      await f.dispose();
    }
  });
  test('process death after inference admission leaves an orphan; a new process cannot redispatch', async () => {
    const f = await createEffectsFixture(),
      children: ChildProcess[] = [];
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        key = randomUUID(),
        base = processInput(f, bearer);
      const one = worker({
        ...base,
        action: 'prepare',
        inference: true,
        operation: key,
        hold: true,
      });
      children.push(one.child);
      await one.wait('READY');
      one.child.send('GO');
      await one.wait('PROVIDER_DISPATCH');
      await new Promise<void>((resolve) => {
        one.child.once('exit', () => resolve());
        one.child.kill('SIGKILL');
      });
      const retry = worker({
        ...base,
        action: 'prepare',
        inference: true,
        operation: key,
      });
      children.push(retry.child);
      await retry.wait('READY');
      retry.child.send('GO');
      expect((await retry.wait('DENIED')).event).toBe('DENIED');
      expect(
        (
          await f.appRoot.query(
            'SELECT state,result FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual([{ state: 'DISPATCHED', result: null }]);
      expect(
        (
          await f.authorityRoot.query(
            'SELECT status FROM timeline_authority.file_effects',
          )
        ).rows,
      ).toEqual([{ status: 'ACTIVE' }]);
      expect(
        (
          await f.authorityRoot.query(
            'SELECT count(*)::int n FROM timeline_authority.wp2_inference_intents',
          )
        ).rows,
      ).toEqual([{ n: 1 }]);
    } finally {
      await Promise.all(children.map((c) => stopCoordinationWorker(c)));
      await f.dispose();
    }
  });
  test('clearing history during provider I/O prevents stale history from being recreated', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    let dispatched!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
        dispatched = resolve;
      }),
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
    let calls = 0;
    global.fetch = async () => {
      calls++;
      dispatched();
      await held;
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: '{"reply":"Synthetic reply","correction":"Hello"}' },
              ],
            },
          },
        ],
      });
    };
    const e = new EffectsInference(
      f.journal(),
      { ...geminiTestConfig, timeoutMs: 20000 },
      'isolated-wp2-only',
    );
    let pending: Promise<unknown> | undefined;
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        key = randomUUID();
      const input = {
        message: 'Hello',
        language: 'en' as const,
        targetLanguage: 'en',
      };
      pending = e.chat(bearer, key, input).catch((error) => error as unknown);
      await started;
      const commands = createIsolatedServiceAdapters(
        f.database(),
        f.authority(),
        f.key,
        {
          confirmation: 'synthetic-m4h-tests',
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
        },
        'wp2-runtime',
      );
      await commands.clearHistory(bearer, 'en', randomUUID());
      release();
      expect(await pending).toMatchObject({
        code: 'EFFECT_INPUT_CHANGED',
        status: 409,
      });
      await expect(e.chat(bearer, key, input)).rejects.toMatchObject({
        code: 'EFFECT_INPUT_CHANGED',
        status: 409,
      });
      expect(calls).toBe(1);
      expect(
        (
          await f.appRoot.query(
            'SELECT count(*)::int n FROM lc_app.chat_messages WHERE user_id=$1',
            [a.user.id],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(
        (
          await f.appRoot.query(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual([{ state: 'RESULT' }]);
    } finally {
      release();
      await pending;
      global.fetch = native;
      e.close();
      await f.dispose();
    }
  });
  test('chat, writing and card create/update persist, replay after executor restart and reject changed intent', async () => {
    const f = await createEffectsFixture();
    let calls = 0;
    const native = global.fetch;
    global.fetch = jest.fn((_url, init) => {
      calls++;
      const body = typeof init?.body === 'string' ? init.body : '';
      const value = body.includes('grammarScore')
        ? {
            grammarScore: 90,
            vocabularyScore: 90,
            clarityScore: 90,
            overallScore: 90,
            corrections: [],
            feedback: 'Synthetic feedback',
            improvedVersion: 'I like learning.',
          }
        : body.includes('mnemonic')
          ? {
              sentences: ['A synthetic word example.'],
              mnemonic: 'Synthetic mnemonic.',
            }
          : { reply: 'Synthetic reply.', correction: 'Hello.' };
      return Promise.resolve(
        new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ text: JSON.stringify(value) }] } },
            ],
          }),
          { status: 200 },
        ),
      );
    });
    const engines: EffectsInference[] = [];
    const engine = () => {
      const e = new EffectsInference(
        f.journal(),
        geminiTestConfig,
        'isolated-wp2-only',
      );
      engines.push(e);
      return e;
    };
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token;
      const chatKey = randomUUID(),
        message = {
          message: 'Hello.',
          language: 'en' as const,
          targetLanguage: 'en',
        };
      const chat = await engine().chat(bearer, chatKey, message);
      expect(await engine().chat(bearer, chatKey, message)).toEqual(chat);
      await expect(
        engine().chat(bearer, chatKey, { ...message, message: 'Different' }),
      ).rejects.toMatchObject({ status: 409 });
      const writingKey = randomUUID(),
        input = {
          topic: 'Learning',
          text: 'I like learning.',
          language: 'en',
          targetLanguage: 'en',
        };
      const writing = await engine().writing(bearer, writingKey, input);
      expect(await engine().writing(bearer, writingKey, input)).toEqual(
        writing,
      );
      const cardKey = randomUUID(),
        command = {
          type: 'create-flashcard' as const,
          input: {
            targetWord: 'apple',
            turkishTranslation: 'elma',
            targetLanguage: 'en',
          },
        };
      const card = await engine().flashcard(bearer, cardKey, command);
      expect(card).toHaveProperty('_id');
      expect(await engine().flashcard(bearer, cardKey, command)).toEqual(card);
      const id = (card as { _id: string })._id;
      await engine().flashcard(bearer, randomUUID(), {
        type: 'update-flashcard',
        id,
        input: { note: 'Synthetic note' },
      });
      expect(calls).toBe(4);
      const rows = await f.appRoot.query<{ state: string }>(
        'SELECT state FROM lc_app.wp2_effect_operations',
      );
      expect(rows.rowCount).toBe(4);
      expect(rows.rows.every((r) => r.state === 'COMPLETE')).toBe(true);
      const effects = await f.authorityRoot.query<{
        kind: string;
        status: string;
      }>('SELECT kind,status FROM timeline_authority.file_effects');
      expect(
        effects.rows.every(
          (r) => r.kind === 'model-inference' && r.status === 'SETTLED',
        ),
      ).toBe(true);
    } finally {
      global.fetch = native;
      engines.forEach((e) => e.close());
      await f.dispose();
    }
  });
  test('provider timeout leaves an orphan and durable dispatch; no retry or completion is manufactured', async () => {
    const f = await createEffectsFixture(),
      native = global.fetch;
    let calls = 0;
    global.fetch = jest.fn((_url, init) => {
      calls++;
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener(
          'abort',
          () => reject(new Error('Synthetic aborted request')),
          { once: true },
        ),
      );
    });
    const e = new EffectsInference(
      f.journal(),
      { ...geminiTestConfig, timeoutMs: 500 },
      'isolated-wp2-only',
    );
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        key = randomUUID();
      const input = {
        topic: 'Learning',
        text: 'I learn.',
        language: 'en',
        targetLanguage: 'en',
      };
      await expect(e.writing(bearer, key, input)).rejects.toMatchObject({
        code: 'PROVIDER_TIMEOUT',
      });
      await expect(e.writing(bearer, key, input)).rejects.toBeDefined();
      expect(calls).toBe(1);
      const rows = await f.appRoot.query<{ state: string; result: unknown }>(
        'SELECT state,result FROM lc_app.wp2_effect_operations',
      );
      expect(rows.rows).toEqual([{ state: 'DISPATCHED', result: null }]);
      const effects = await f.authorityRoot.query<{ status: string }>(
        'SELECT status FROM timeline_authority.file_effects',
      );
      expect(effects.rows).toEqual([{ status: 'ACTIVE' }]);
    } finally {
      global.fetch = native;
      e.close();
      await f.dispose();
    }
  });
});
function storageConfig(): ObjectConfig {
  return {
    endpoint: 'http://object-store:8333',
    bucket: 'language-coach-wp2-a',
    namespace: 'wp2-objects-a',
    environment: 'synthetic-m4b',
    storageIdentity: 'wp2-object-store',
    accessKey: process.env.WP2_OBJECT_ACCESS_KEY!,
    secretKey: process.env.WP2_OBJECT_SECRET_KEY!,
    timeout: 3000,
  };
}
async function raster() {
  const buffer = await sharp({
    create: { width: 2, height: 2, channels: 3, background: '#356789' },
  })
    .png()
    .toBuffer();
  return {
    buffer,
    mimetype: 'image/png',
    originalname: 'synthetic.png',
    size: buffer.length,
  } as Express.Multer.File;
}
function worker(input: Record<string, unknown>) {
  const child = fork(
    resolve(__dirname, 'effects-process.test-support.ts'),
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
  const messages: {
    event: string;
    value?: { id?: string; claimed?: boolean };
    code?: string;
  }[] = [];
  child.on('message', (m) => messages.push(m as (typeof messages)[number]));
  child.send(input);
  return {
    child,
    wait: async (event: string | readonly string[]) => {
      const expected = typeof event === 'string' ? [event] : event;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const m = messages.find((m) => expected.includes(m.event));
        if (m) return m;
        if (
          messages.some((m) => m.event === 'ERROR') ||
          child.exitCode !== null ||
          child.signalCode !== null
        )
          throw Error('WORKER_FAILED_BEFORE_' + expected.join('|'));
        await new Promise((r) => setTimeout(r, 10));
      }
      throw Error('WORKER_TIMEOUT_' + expected.join('|'));
    },
  };
}
function processInput(
  f: Awaited<ReturnType<typeof createEffectsFixture>>,
  bearer: string,
) {
  const w = f.w.config();
  return {
    applicationUri: f.appConfig('runtime').connectionString,
    identity: f.appIdentity,
    authorityUri: f.authorityConfig().connectionString,
    witness: { ...w, connectionString: w.connectionString },
    key: f.key,
    bearer,
  };
}

describe('WP2 real isolated effects and reference authority', () => {
  test('reviewed successor SQL has its exact fixed catalog', async () => {
    const f = await createGenerationFixture();
    try {
      await migrateInactiveRuntime(
        f.appMigrator,
        f.appConfig('migrator'),
        'isolated-wp1-only',
      );
      const loaded = loadEffectsRuntime();
      await f.appMigrator.query('BEGIN');
      try {
        await f.appMigrator.query('SET LOCAL ROLE lc_app_owner');
        await f.appMigrator.query(loaded.sql);
        const actual = await coordinationCatalogDigest(
          f.appMigrator,
          'application',
        );
        console.log('WP2_REVIEWED_CATALOG_SHA256', actual);
        expect(actual).toBe(loaded.manifest.catalogSha256);
      } finally {
        await f.appMigrator.query('ROLLBACK');
      }
    } finally {
      await f.dispose();
    }
  });
  test('reviewed upload authority SQL has its exact fixed catalog', async () => {
    const f = await createGenerationFixture('isolated-wp2-only');
    try {
      const loaded = loadEffectsAuthority();
      await f.authorityRoot.query('BEGIN');
      try {
        await f.authorityRoot.query(loaded.sql);
        const actual = await coordinationCatalogDigest(
          f.authorityRoot,
          'authority',
        );
        console.log('WP2_REVIEWED_AUTHORITY_SHA256', actual);
        expect(actual).toBe(loaded.manifest.catalogSha256);
      } finally {
        await f.authorityRoot.query('ROLLBACK');
      }
    } finally {
      await f.dispose();
    }
  });
  test('real journal preparation and one-way claims are durable, idempotent and owner-bound', async () => {
    const f = await createEffectsFixture();
    try {
      const a = await f
        .allocator()
        .guest(randomUUID(), randomBytes(32).toString('hex'));
      const bearer = 'Bearer ' + a.access_token,
        j = f.journal(),
        key = randomUUID();
      const p = await j.prepare(
        bearer,
        'chat',
        key,
        { message: 'hello' },
        { message: 'hello' },
      );
      expect(
        (
          await f
            .journal()
            .prepare(
              bearer,
              'chat',
              key,
              { message: 'hello' },
              { ignored: 'new plan' },
            )
        ).id,
      ).toBe(p.id);
      await expect(
        j.prepare(bearer, 'chat', key, { message: 'changed' }, {}),
      ).rejects.toMatchObject({ status: 409 });
      const first = await j.claim(bearer, p.id);
      expect(first.claimed).toBe(true);
      expect((await f.journal().claim(bearer, p.id)).claimed).toBe(false);
      const saved = await j.result(bearer, first.operation, {
        reply: 'actual transport is tested separately',
      });
      expect(saved.state).toBe('RESULT');
      await j.transact(bearer, (tx, owner) =>
        j.record(tx, owner, saved, 'COMPLETE'),
      );
      expect((await f.journal().read(bearer, p.id)).state).toBe('COMPLETE');
      const other = await f
        .allocator()
        .guest(randomUUID(), randomBytes(32).toString('hex'));
      await expect(
        j.read('Bearer ' + other.access_token, p.id),
      ).rejects.toMatchObject({ status: 401 });
      const c = await f.appClient();
      await expect(
        c.query('UPDATE lc_app.wp2_effect_operations SET state=$1', [
          'PREPARED',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await f.dispose();
    }
  });
  test('unknown outcomes do not redispatch and rollback does not leave partial journal state', async () => {
    const f = await createEffectsFixture();
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        j = f.journal(),
        key = randomUUID();
      let calls = 0;
      // Controlled transport simulation ONLY. The application journal has no
      // generic executor; real upload transport is tested against SeaweedFS.
      const attempt = async () => {
        const journal = f.journal(),
          op = await journal.prepare(
            bearer,
            'writing',
            key,
            { text: 'hello' },
            {},
          ),
          claim = await journal.claim(bearer, op.id);
        if (!claim.claimed) return journal.pending();
        calls++;
        throw Error('lost response');
      };
      await expect(attempt()).rejects.toThrow('lost response');
      await expect(attempt()).rejects.toMatchObject({ status: 503 });
      expect(calls).toBe(1);
      const before = await f.appRoot.query<{ n: number }>(
        'SELECT count(*)::int n FROM lc_app.wp2_effect_operations',
      );
      await expect(
        j.transact(bearer, async (tx, owner) => {
          await repositoryQuery(
            j.scope,
            tx,
            'SELECT lc_app.wp2_effect_prepare($1,$2,$3,$4,$5,$6)',
            [randomUUID(), owner, 'chat', randomUUID(), 'a'.repeat(64), '{}'],
          );
          throw Error('forced rollback');
        }),
      ).rejects.toBeDefined();
      expect(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual(before.rows);
    } finally {
      await f.dispose();
    }
  });
  test('effect authorization rejects missing expiry, other tenant audience and unsupported algorithms', async () => {
    const f = await createEffectsFixture();
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        jwt = new JwtService({ secret: f.key }),
        scope = inactiveJwtScope(f.appIdentity),
        j = f.journal();
      for (const token of [
        jwt.sign({ sub: a.user.id }, scope),
        jwt.sign(
          { sub: a.user.id },
          { ...scope, audience: 'other-tenant', expiresIn: '1h' },
        ),
        jwt.sign(
          { sub: a.user.id },
          { ...scope, algorithm: 'HS384', expiresIn: '1h' },
        ),
      ])
        await expect(
          j.read('Bearer ' + token, randomUUID()),
        ).rejects.toMatchObject({ status: 401 });
      expect(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM lc_app.wp2_effect_operations',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      await f.dispose();
    }
  });
  test('every current projection is enrolled; frozen and other-owner references protect objects; tombstones reject later references', async () => {
    const f = await createEffectsFixture();
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        other = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        j = f.journal(),
        bearer = 'Bearer ' + a.access_token,
        id = randomUUID(),
        url = '/uploads/community/' + id + '.png';
      await j.transact(bearer, (tx, owner) =>
        repositoryQuery(
          j.scope,
          tx,
          `INSERT INTO lc_app.wp2_objects(id,tenant,owner_id,public_url,object_key,version,sha256,bytes,content_type,timeline_id,generation) VALUES($1,$2,$3,$4,$5,'synthetic-version',$6,12,'image/png',$7,1)`,
          [
            id,
            f.appIdentity.storageIdentity,
            owner,
            url,
            objectKey(storageConfig(), M4B_TIMELINE, 1, id + '.png'),
            'a'.repeat(64),
            M4B_TIMELINE,
          ],
        ),
      );
      const tables = await f.appRoot.query<{ n: number }>(
        "SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lc_app' AND c.relkind='r' AND c.relname NOT IN ('wp2_storage_binding','wp2_objects','wp2_reference_sources','wp2_references','wp2_exclusions','media_reference_gate','media_reference_exclusions')",
      );
      expect(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM lc_app.wp2_reference_sources',
          )
        ).rows,
      ).toEqual(tables.rows);
      await f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
        url,
        other.user.id,
      ]);
      expect(
        (
          await f.appRoot.query(
            'SELECT source_table FROM lc_app.wp2_references WHERE object_id=$1',
            [id],
          )
        ).rows,
      ).toEqual([{ source_table: 'users' }]);
      const media = new EffectsMedia(j, storageConfig(), 'isolated-wp2-only'),
        key = randomUUID();
      await expect(
        media.exclude(bearer, id, key, 'b'.repeat(64)),
      ).rejects.toBeDefined();
      await expect(
        media.exclude('Bearer ' + other.access_token, id, key, 'b'.repeat(64)),
      ).rejects.toBeDefined();
      await f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
        'Guest',
        other.user.id,
      ]);
      const excluded = await media.exclude(bearer, id, key, 'b'.repeat(64));
      expect(excluded).toMatchObject({
        excluded: true,
        physicalDeletionAuthorized: false,
        deletionActuator: 'DISABLED',
      });
      expect(await media.exclude(bearer, id, key, 'b'.repeat(64))).toEqual(
        excluded,
      );
      await expect(
        f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
          url,
          other.user.id,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      const c = await f.appClient();
      await expect(
        c.query('SELECT lc_app.m6e_exclude_media($1::jsonb)', ['{}']),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await f.dispose();
    }
  });
  test('independent processes share one durable preparation/claim and an interrupted claim is never reacquired', async () => {
    const f = await createEffectsFixture(),
      children: ChildProcess[] = [];
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token,
        base = processInput(f, bearer),
        key = randomUUID();
      const workers = [
        worker({ ...base, action: 'prepare', operation: key }),
        worker({ ...base, action: 'prepare', operation: key }),
      ];
      children.push(...workers.map((w) => w.child));
      await Promise.all(workers.map((w) => w.wait('READY')));
      workers.forEach((w) => w.child.send('GO'));
      const prepared = await Promise.all(workers.map((w) => w.wait('RESULT')));
      expect(prepared[0].value!.id).toBe(prepared[1].value!.id);
      const id = prepared[0].value!.id;
      const claims = [
        worker({ ...base, action: 'claim', id }),
        worker({ ...base, action: 'claim', id }),
      ];
      children.push(...claims.map((w) => w.child));
      await Promise.all(claims.map((w) => w.wait('READY')));
      claims.forEach((w) => w.child.send('GO'));
      expect(
        (await Promise.all(claims.map((w) => w.wait('RESULT'))))
          .map((r) => r.value!.claimed)
          .sort(),
      ).toEqual([false, true]);
      const second = await f
          .journal()
          .prepare(bearer, 'chat', randomUUID(), { message: 'crash' }, {}),
        interrupted = worker({ ...base, action: 'claim-hold', id: second.id });
      children.push(interrupted.child);
      await interrupted.wait('READY');
      interrupted.child.send('GO');
      expect((await interrupted.wait('COMMITTED')).value!.claimed).toBe(true);
      await stopCoordinationWorker(interrupted.child);
      const retry = worker({ ...base, action: 'claim', id: second.id });
      children.push(retry.child);
      await retry.wait('READY');
      retry.child.send('GO');
      expect((await retry.wait('RESULT')).value!.claimed).toBe(false);
      expect((await f.journal().read(bearer, second.id)).state).toBe(
        'DISPATCHED',
      );
    } finally {
      await Promise.all(children.map(stopCoordinationWorker));
      await f.dispose();
    }
  });
  test.each([
    ['reference', false],
    ['exclude', false],
    ['reference', true],
    ['exclude', true],
  ] as const)(
    'independent-process %s-first race (direct SQL writer=%s) excludes or retains safely',
    async (first, raw) => {
      const f = await createEffectsFixture(),
        children: ChildProcess[] = [];
      try {
        const a = await f
            .allocator()
            .guest(randomUUID(), randomBytes(32).toString('hex')),
          bearer = 'Bearer ' + a.access_token,
          j = f.journal(),
          id = randomUUID(),
          url = '/uploads/community/' + id + '.png',
          base = { ...processInput(f, bearer), raw, rawOwner: a.user.id };
        // SQL-only synthetic metadata: this test claims reference serialization,
        // never a real object upload or physical deletion.
        await j.transact(bearer, (tx, owner) =>
          repositoryQuery(
            j.scope,
            tx,
            `INSERT INTO lc_app.wp2_objects(id,tenant,owner_id,public_url,object_key,version,sha256,bytes,content_type,timeline_id,generation) VALUES($1,$2,$3,$4,$5,'synthetic-race-version',$6,12,'image/png',$7,1)`,
            [
              id,
              f.appIdentity.storageIdentity,
              owner,
              url,
              objectKey(storageConfig(), M4B_TIMELINE, 1, id + '.png'),
              'a'.repeat(64),
              M4B_TIMELINE,
            ],
          ),
        );
        const aWorker = worker({
            ...base,
            action: first,
            id,
            url,
            operation: randomUUID(),
            hold: true,
          }),
          bWorker = worker({
            ...base,
            action: first === 'reference' ? 'exclude' : 'reference',
            id,
            url,
            operation: randomUUID(),
          });
        children.push(aWorker.child, bWorker.child);
        await Promise.all([aWorker.wait('READY'), bWorker.wait('READY')]);
        aWorker.child.send('GO');
        await aWorker.wait('HELD');
        bWorker.child.send('GO');
        const deadline = Date.now() + 3000;
        let blocked = false;
        while (Date.now() < deadline) {
          const r = await f.appRoot.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND usename='lc_app_runtime' AND wait_event_type='Lock') waiting",
            [f.appName],
          );
          if (r.rows[0].waiting) {
            blocked = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        expect(blocked).toBe(true);
        aWorker.child.send('RELEASE');
        await aWorker.wait('RESULT');
        const denied = await bWorker.wait('DENIED');
        if (raw) expect(denied.code).toBe('23514');
        const refs = (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_references WHERE object_id=$1',
              [id],
            )
          ).rows[0].n,
          exclusions = (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_exclusions WHERE object_id=$1',
              [id],
            )
          ).rows[0].n;
        expect({ refs, exclusions }).toEqual(
          first === 'reference'
            ? { refs: 1, exclusions: 0 }
            : { refs: 0, exclusions: 1 },
        );
      } finally {
        await Promise.all(children.map(stopCoordinationWorker));
        await f.dispose();
      }
    },
  );
});

(process.env.WP2_OBJECT_ACCESS_KEY ? describe : describe.skip)(
  'WP2 REAL SeaweedFS and unified Nest runtime',
  () => {
    async function unreferenced(
      f: Awaited<ReturnType<typeof createEffectsFixture>>,
    ) {
      const a = await f
        .allocator()
        .guest(randomUUID(), randomBytes(32).toString('hex'));
      const bearer = 'Bearer ' + a.access_token,
        j = f.journal(),
        config = storageConfig();
      const id = randomUUID(),
        name = id + '.png',
        image = await raster();
      const hash = createHash('sha256').update(image.buffer).digest('hex');
      const object = objectKey(config, M4B_TIMELINE, 1, name);
      const store = new S3ObjectStorage(config);
      // Genuine unattached synthetic upload, with authority evidence; no business
      // receipt/reference is removed to manufacture deletion eligibility.
      await j.authority.createObjectEffect(
        {
          operationId: randomUUID(),
          requestHash: hash,
          id,
          publicName: name,
          environment: config.environment,
          namespace: config.namespace,
          bucket: config.bucket,
          storageIdentity: config.storageIdentity,
          key: object,
          ownerHash: createHash('sha256').update(a.user.id).digest('hex'),
          sha256: hash,
          bytes: image.buffer.length,
          contentType: 'image/png',
        },
        () => store.createImmutable(object, image.buffer, 'image/png'),
        (info) =>
          j.transact(bearer, (tx, owner) =>
            repositoryQuery(
              j.scope,
              tx,
              'INSERT INTO lc_app.wp2_objects(id,tenant,owner_id,public_url,object_key,version,sha256,bytes,content_type,timeline_id,generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1)',
              [
                id,
                f.appIdentity.storageIdentity,
                owner,
                '/uploads/community/' + name,
                object,
                info.version,
                hash,
                info.size,
                info.contentType,
                M4B_TIMELINE,
              ],
            ),
          ),
      );
      return {
        a,
        bearer,
        j,
        id,
        url: '/uploads/community/' + name,
        image,
        store,
        media: new EffectsMedia(j, config, 'isolated-wp2-only'),
      };
    }
    test('verified exclusion binds real object/version/store and protects other-owner references and permissions', async () => {
      const f = await createEffectsFixture();
      try {
        const x = await unreferenced(f),
          key = randomUUID();
        const other = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex'));
        await expect(
          x.media.prepareExclusion('Bearer ' + other.access_token, x.id, key),
        ).rejects.toBeDefined();
        await f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
          x.url,
          other.user.id,
        ]);
        await expect(
          x.media.prepareExclusion(x.bearer, x.id, key),
        ).rejects.toBeDefined();
        await f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
          'Guest',
          other.user.id,
        ]);
        const first = await x.media.prepareExclusion(x.bearer, x.id, key);
        expect(first).toMatchObject({
          allWritersVerified: false,
          physicalDeletionAuthorized: false,
          unlinkAuthorized: false,
          deletionActuator: 'DISABLED',
          object: { id: x.id, owner_id: x.a.user.id },
        });
        expect(
          await new EffectsMedia(
            f.journal(),
            storageConfig(),
            'isolated-wp2-only',
          ).prepareExclusion(x.bearer, x.id, key),
        ).toEqual(first);
        await expect(
          x.media.prepareExclusion(x.bearer, x.id, randomUUID()),
        ).rejects.toBeDefined();
        const client = await f.appClient();
        await expect(
          client.query('DELETE FROM lc_app.wp2_exclusions'),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(
          client.query(
            'ALTER TABLE lc_app.users DISABLE TRIGGER wp2_reference_before',
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(
          x.store.delete(first.object.object_key),
        ).rejects.toBeDefined();
        expect(
          await x.store.read(first.object.object_key, first.object.version),
        ).toEqual(x.image.buffer);
      } finally {
        await f.dispose();
      }
    });
    test('denied real S3 verification retains the guard and a correct restarted retry verifies without deletion', async () => {
      const f = await createEffectsFixture();
      try {
        const x = await unreferenced(f),
          key = randomUUID();
        const denied = new EffectsMedia(
          f.journal(),
          { ...storageConfig(), secretKey: randomBytes(32).toString('hex') },
          'isolated-wp2-only',
        );
        await expect(
          denied.prepareExclusion(x.bearer, x.id, key),
        ).rejects.toBeDefined();
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_exclusions WHERE object_id=$1',
              [x.id],
            )
          ).rows[0].n,
        ).toBe(1);
        await expect(
          f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
            x.url,
            x.a.user.id,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        expect(
          await x.media.prepareExclusion(x.bearer, x.id, key),
        ).toMatchObject({ physicalDeletionAuthorized: false });
      } finally {
        await f.dispose();
      }
    });
    test('lost exclusion COMMIT acknowledgment never reports success and a fresh process recovers the exact guard', async () => {
      const f = await createEffectsFixture(),
        proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit');
      let database: ApplicationDatabase | undefined;
      try {
        const x = await unreferenced(f),
          key = randomUUID(),
          port = await proxy.listen();
        database = new ApplicationDatabase(f.appConfig('runtime', port));
        const media = new EffectsMedia(
          new EffectJournal(
            database,
            f.authority(),
            f.key,
            'isolated-wp2-only',
          ),
          storageConfig(),
          'isolated-wp2-only',
        );
        proxy.armOnQuery('wp2_exclude');
        await expect(
          media.prepareExclusion(x.bearer, x.id, key),
        ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_exclusions WHERE object_id=$1',
              [x.id],
            )
          ).rows[0].n,
        ).toBe(1);
        const restarted = worker({
          ...processInput(f, x.bearer),
          storage: storageConfig(),
          operation: key,
          id: x.id,
          action: 'prepare-exclusion',
        });
        try {
          await restarted.wait('READY');
          restarted.child.send('GO');
          expect((await restarted.wait('RESULT')).value).toMatchObject({
            physicalDeletionAuthorized: false,
            unlinkAuthorized: false,
          });
        } finally {
          await stopCoordinationWorker(restarted.child);
        }
      } finally {
        await proxy.close();
        await database?.close();
        await f.dispose();
      }
    });

    test('independent exclusion workers survive guard-commit process death and concurrent retries', async () => {
      const f = await createEffectsFixture(),
        children: ChildProcess[] = [];
      try {
        const x = await unreferenced(f),
          key = randomUUID();
        const input = {
          ...processInput(f, x.bearer),
          storage: storageConfig(),
          operation: key,
          id: x.id,
          action: 'prepare-exclusion',
        };
        const interrupted = worker({ ...input, hold: true });
        children.push(interrupted.child);
        await interrupted.wait('READY');
        interrupted.child.send('GO');
        await interrupted.wait('COMMITTED');
        await expect(
          f.appRoot.query('UPDATE lc_app.users SET name=$1 WHERE id=$2', [
            x.url,
            x.a.user.id,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        await stopCoordinationWorker(interrupted.child);
        const peers = [worker(input), worker(input)];
        children.push(...peers.map((p) => p.child));
        await Promise.all(peers.map((p) => p.wait('READY')));
        peers.forEach((p) => p.child.send('GO'));
        const results = await Promise.all(peers.map((p) => p.wait('RESULT')));
        expect(results[0].value).toEqual(results[1].value);
        expect(results[0].value).toMatchObject({
          physicalDeletionAuthorized: false,
          unlinkAuthorized: false,
        });
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_exclusions WHERE object_id=$1',
              [x.id],
            )
          ).rows[0].n,
        ).toBe(1);
      } finally {
        await Promise.all(children.map(stopCoordinationWorker));
        await f.dispose();
      }
    });
    test('CLOSE acknowledged during exact S3 observation refuses exclusion success and preserves its guard', async () => {
      const f = await createEffectsFixture();
      const native = Reflect.get(S3ObjectStorage.prototype, 'read');
      let release!: () => void;
      let pending: Promise<unknown> | undefined;
      try {
        const x = await unreferenced(f),
          key = randomUUID();
        let reached!: () => void,
          armed = true;
        const barrier = new Promise<void>((r) => {
          reached = r;
        });
        const held = new Promise<void>((r) => {
          release = r;
        });
        S3ObjectStorage.prototype.read = async function (
          this: S3ObjectStorage,
          ...args: Parameters<S3ObjectStorage['read']>
        ) {
          const result = await (native.apply(this, args) as Promise<Buffer>);
          if (armed && String(args[0]).includes(x.id)) {
            armed = false;
            reached();
            await held;
          }
          return result;
        };
        pending = x.media.prepareExclusion(x.bearer, x.id, key);
        // Attach rejection handling immediately; an expected failure is not an unhandled effect.
        const denied = expect(pending).rejects.toBeDefined();
        await Promise.race([
          barrier,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error('STORAGE_BARRIER_TIMEOUT')),
              10000,
            ).unref(),
          ),
        ]);
        await f.coordinator.control(await f.closePlan());
        release();
        await denied;
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_exclusions WHERE object_id=$1',
              [x.id],
            )
          ).rows[0].n,
        ).toBe(1);
        await f.coordinator.control(await f.resume.plan());
        expect(
          await x.media.prepareExclusion(x.bearer, x.id, key),
        ).toMatchObject({ physicalDeletionAuthorized: false });
      } finally {
        release?.();
        await pending?.catch(() => undefined);
        S3ObjectStorage.prototype.read = native;
        await f.dispose();
      }
    });

    test('a completed real upload cannot create another post when its domain receipt is missing', async () => {
      const f = await createEffectsFixture();
      try {
        const a = await f
            .allocator()
            .guest(randomUUID(), randomBytes(32).toString('hex')),
          bearer = 'Bearer ' + a.access_token,
          j = f.journal(),
          media = new EffectsMedia(j, storageConfig(), 'isolated-wp2-only'),
          key = randomUUID(),
          file = await raster();
        const post = await media.createPost(
          bearer,
          key,
          'en',
          'Synthetic image',
          file,
        );
        await loseReceiptInSyntheticRestore(f, 'mutation', key);
        await expect(
          media.createPost(bearer, key, 'en', 'Synthetic image', file),
        ).rejects.toMatchObject({ category: 'IDENTITY' });
        expect(
          (await f.appRoot.query('SELECT id FROM lc_app.community_posts')).rows,
        ).toEqual([{ id: (post as { _id: string })._id }]);
        expect(
          (
            await f.authorityRoot.query(
              'SELECT count(*)::int n FROM timeline_authority.file_effects',
            )
          ).rows,
        ).toEqual([{ n: 1 }]);
        expect(
          (
            await f.appRoot.query(
              'SELECT state FROM lc_app.wp2_effect_operations',
            )
          ).rows,
        ).toEqual([{ state: 'COMPLETE' }]);
      } finally {
        await f.dispose();
      }
    });
    test('the actual Nest provider graph executes all four text routes and enforces owner and operation-key boundaries (model transport SIMULATED)', async () => {
      const f = await createEffectsFixture(),
        native = global.fetch;
      let runtime:
          | Awaited<ReturnType<typeof createInactiveRuntime>>
          | undefined,
        calls = 0;
      global.fetch = async (
        url: string | URL | Request,
        init?: RequestInit,
      ) => {
        const address = url instanceof Request ? url.url : String(url);
        if (new URL(address).hostname !== 'generativelanguage.googleapis.com')
          return await native(url, init);
        calls++;
        const body = typeof init?.body === 'string' ? init.body : '';
        const result = body.includes('grammarScore')
          ? {
              grammarScore: 90,
              vocabularyScore: 90,
              clarityScore: 90,
              overallScore: 90,
              corrections: [],
              feedback: 'Synthetic',
              improvedVersion: 'I learn.',
            }
          : body.includes('mnemonic')
            ? {
                sentences: ['A synthetic apple.'],
                mnemonic: 'Synthetic mnemonic.',
              }
            : { reply: 'Synthetic reply', correction: 'Hello' };
        return Response.json({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(result) }] } },
          ],
        });
      };
      try {
        runtime = await createInactiveRuntime({
          ...f.dependencies(storageConfig()),
          textInference: geminiTestConfig,
        });
        const a = await runtime.allocation.guest(
            randomUUID(),
            randomBytes(32).toString('hex'),
          ),
          other = await runtime.allocation.guest(
            randomUUID(),
            randomBytes(32).toString('hex'),
          );
        const headers = {
            Authorization: ['Bearer', a.access_token].join(' '),
            'X-Client-Protocol': '2',
            'X-Data-Timeline': M4B_TIMELINE,
          },
          http = () => request(runtime!.app.getHttpServer());
        const body = { message: 'Hello', language: 'en', targetLanguage: 'en' },
          chatKey = randomUUID();
        await http().post('/ai-coach/chat').send(body).expect(401);
        const chat = await http()
          .post('/ai-coach/chat')
          .set(headers)
          .set('X-Idempotency-Key', chatKey)
          .send(body)
          .expect(201);
        expect(
          (
            await http()
              .post('/ai-coach/chat')
              .set(headers)
              .set('X-Idempotency-Key', chatKey)
              .send(body)
              .expect(201)
          ).body as unknown,
        ).toEqual(chat.body as unknown);
        const writing = {
          topic: 'Learning',
          text: 'I learn.',
          language: 'en',
          targetLanguage: 'en',
        };
        await http()
          .post('/ai-coach/writing-check')
          .set(headers)
          .send(writing)
          .expect(400);
        await http()
          .post('/ai-coach/writing-check')
          .set(headers)
          .set('X-Idempotency-Key', randomUUID())
          .send(writing)
          .expect(201);
        const card = await http()
          .post('/flashcards')
          .set(headers)
          .set('X-Idempotency-Key', randomUUID())
          .send({
            targetWord: 'apple',
            turkishTranslation: 'elma',
            targetLanguage: 'en',
          })
          .expect(201);
        const id = (card.body as { _id: string })._id;
        await http()
          .put('/flashcards/' + id)
          .set({
            ...headers,
            Authorization: ['Bearer', other.access_token].join(' '),
          })
          .set('X-Idempotency-Key', randomUUID())
          .send({ note: 'Forbidden' })
          .expect(403);
        await http()
          .put('/flashcards/' + id)
          .set(headers)
          .set('X-Idempotency-Key', randomUUID())
          .send({ note: 'Allowed' })
          .expect(200);
        expect(calls).toBe(4);
        expect(
          (
            await f.appRoot.query(
              'SELECT state FROM lc_app.wp2_effect_operations',
            )
          ).rows,
        ).toEqual(Array.from({ length: 4 }, () => ({ state: 'COMPLETE' })));
        await http().get('/health/ready').expect(503);
      } finally {
        global.fetch = native;
        await runtime?.app.close();
        await f.dispose();
      }
    });
    test('independent real upload processes and a restarted retry create one object and one post', async () => {
      const f = await createEffectsFixture(),
        children: ChildProcess[] = [];
      try {
        const a = await f
            .allocator()
            .guest(randomUUID(), randomBytes(32).toString('hex')),
          bearer = 'Bearer ' + a.access_token,
          key = randomUUID(),
          base = {
            ...processInput(f, bearer),
            storage: storageConfig(),
            operation: key,
            action: 'upload',
          };
        const peers = [worker(base), worker(base)];
        children.push(...peers.map((p) => p.child));
        await Promise.all(peers.map((p) => p.wait('READY')));
        peers.forEach((p) => p.child.send('GO'));
        const results = await Promise.all(
            peers.map((p) => p.wait(['RESULT', 'DENIED'])),
          ),
          successful = results.filter((r) => r.event === 'RESULT');
        expect(successful.length).toBeGreaterThanOrEqual(1);
        const id = successful[0].value!.id;
        expect(id).toMatch(/^[a-f0-9]{24}$/);
        const restarted = worker(base);
        children.push(restarted.child);
        await restarted.wait('READY');
        restarted.child.send('GO');
        expect((await restarted.wait('RESULT')).value!.id).toBe(id);
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.wp2_objects',
            )
          ).rows[0].n,
        ).toBe(1);
        expect(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.community_posts WHERE image_url IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(1);
        expect(
          (
            await f.authorityRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM timeline_authority.objects',
            )
          ).rows[0].n,
        ).toBe(1);
        expect(
          (
            await f.authorityRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM timeline_authority.file_effects',
            )
          ).rows[0].n,
        ).toBe(1);
      } finally {
        await Promise.all(children.map(stopCoordinationWorker));
        await f.dispose();
      }
    });
    test('runtime initialization rejects an incompatible real store binding and closes accepted resources', async () => {
      const f = await createEffectsFixture();
      try {
        const database = f.database(),
          metadata = f.database('reference', undefined, {
            APPLICATION_PG_POOL_MAX: '1',
          }),
          authority = f.authority();
        await expect(
          createInactiveRuntime({
            confirmation: 'isolated-wp2-only',
            profile: 'wp2-runtime',
            database,
            metadata,
            authority,
            key: f.key,
            dataTimelineId: M4B_TIMELINE,
            generation: '1',
            objectStorage: {
              ...storageConfig(),
              bucket: 'language-coach-wp2-b',
              namespace: 'wp2-objects-b',
              storageIdentity: 'wp2-object-store-b',
              accessKey: process.env.WP2_OTHER_ACCESS_KEY!,
              secretKey: process.env.WP2_OTHER_SECRET_KEY!,
            },
          }),
        ).rejects.toBeDefined();
        expect(database.metrics().closing).toBe(true);
        expect(metadata.metrics().closing).toBe(true);
      } finally {
        await f.dispose();
      }
    });
    test.each(['drop-after-commit', 'pause-before-commit'] as const)(
      'real upload and %s retain uncertainty, then observe the exact durable object for recovery',
      async (mode) => {
        const f = await createEffectsFixture(),
          proxy = new CommitBoundaryProxy('app-postgres', mode);
        let closed = false,
          db: ApplicationDatabase | undefined;
        try {
          const port = await proxy.listen(),
            a = await f
              .allocator()
              .guest(randomUUID(), randomBytes(32).toString('hex')),
            bearer = 'Bearer ' + a.access_token,
            key = randomUUID(),
            file = await raster();
          db = new ApplicationDatabase(f.appConfig('runtime', port));
          const media = new EffectsMedia(
            new EffectJournal(db, f.authority(), f.key, 'isolated-wp2-only'),
            storageConfig(),
            'isolated-wp2-only',
          );
          proxy.armOnQuery('INSERT INTO lc_app.wp2_objects');
          const attempt = expect(
            media.createPost(
              bearer,
              key,
              'English',
              'cross-resource fault',
              file,
            ),
          ).rejects.toBeDefined();
          await proxy.reached;
          if (mode === 'pause-before-commit') {
            await proxy.close();
            closed = true;
          }
          await attempt;
          expect(
            (
              await f.appRoot.query<{ n: number }>(
                'SELECT count(*)::int n FROM lc_app.wp2_objects',
              )
            ).rows[0].n,
          ).toBe(mode === 'drop-after-commit' ? 1 : 0);
          expect(
            (
              await f.appRoot.query(
                'SELECT state FROM lc_app.wp2_effect_operations',
              )
            ).rows,
          ).toEqual([
            { state: mode === 'drop-after-commit' ? 'RESULT' : 'DISPATCHED' },
          ]);
          const o = (
            await f.authorityRoot.query<{
              status: string;
              object_key: string;
              version_id: string;
              bytes: string;
              public_name: string;
            }>('SELECT * FROM timeline_authority.objects')
          ).rows[0];
          expect(o.status).toBe('STORED');
          expect(
            (
              await new S3ObjectStorage(storageConfig()).read(
                o.object_key,
                o.version_id,
              )
            ).length,
          ).toBe(Number(o.bytes));
          expect(
            (
              await f.authorityRoot.query<{ n: number }>(
                'SELECT orphan_effect_count::int n FROM timeline_authority.current_state',
              )
            ).rows[0].n,
          ).toBe(1);
          const fresh = new EffectsMedia(
            f.journal(),
            storageConfig(),
            'isolated-wp2-only',
          );
          await expect(
            fresh.read(bearer, '/uploads/community/' + o.public_name),
          ).rejects.toBeDefined();
          const recovered = await fresh.createPost(
            bearer,
            key,
            'English',
            'cross-resource fault',
            file,
          );
          expect((recovered as { imageUrl: string }).imageUrl).toBe(
            '/uploads/community/' + o.public_name,
          );
          expect(
            (await fresh.read(bearer, '/uploads/community/' + o.public_name))
              .buffer.length,
          ).toBe(Number(o.bytes));
          expect((await f.operator.snapshot()).orphan_effect_count).toBe('0');
          expect(
            (
              await f.appRoot.query(
                'SELECT state FROM lc_app.wp2_effect_operations',
              )
            ).rows,
          ).toEqual([{ state: 'COMPLETE' }]);
          expect(
            (
              await f.authorityRoot.query<{ n: number }>(
                'SELECT count(*)::int n FROM timeline_authority.objects',
              )
            ).rows[0].n,
          ).toBe(1);
        } finally {
          if (!closed) await proxy.close();
          await db?.close();
          await f.dispose();
        }
      },
    );
    test('real upload, exact-version read, durable duplicate, owner denial and frozen-reference exclusion', async () => {
      const f = await createEffectsFixture();
      try {
        const a = await f
            .allocator()
            .guest(randomUUID(), randomBytes(32).toString('hex')),
          bearer = 'Bearer ' + a.access_token,
          j = f.journal(),
          media = new EffectsMedia(j, storageConfig(), 'isolated-wp2-only'),
          file = await raster(),
          key = randomUUID();
        await media.checkAvailability();
        const first = await media.createPost(
          bearer,
          key,
          'English',
          'Synthetic image',
          file,
        );
        expect(
          await new EffectsMedia(
            f.journal(),
            storageConfig(),
            'isolated-wp2-only',
          ).createPost(bearer, key, 'English', 'Synthetic image', file),
        ).toEqual(first);
        const o = (
          await f.appRoot.query<StoredImage>('SELECT * FROM lc_app.wp2_objects')
        ).rows[0];
        const read = await media.read(bearer, o.public_url);
        expect(read.buffer.length).toBe(o.bytes);
        expect(read.contentType).toBe('image/png');
        await expect(media.read('', o.public_url)).rejects.toMatchObject({
          status: 401,
        });
        await expect(
          media.read(bearer, '/uploads/community/../control/identity.json'),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          media.exclude(bearer, o.id, randomUUID(), 'b'.repeat(64)),
        ).rejects.toBeDefined();
        // Removing a synthetic fixture's current post via trusted test admin does not
        // release immutable receipt/result retention references or authorize deletion.
        await f.appRoot.query(
          'DELETE FROM lc_app.community_posts WHERE image_url=$1',
          [o.public_url],
        );
        await expect(media.read(bearer, o.public_url)).rejects.toMatchObject({
          status: 404,
        });
        await expect(
          media.exclude(bearer, o.id, randomUUID(), 'b'.repeat(64)),
        ).rejects.toBeDefined();
        expect(
          (
            await f.appRoot.query(
              'SELECT state FROM lc_app.wp2_effect_operations',
            )
          ).rows,
        ).toEqual([{ state: 'COMPLETE' }]);
        expect(
          (
            await j.authority.objectObservation(
              o.public_url.slice('/uploads/community/'.length),
            )
          )?.status,
        ).toBe('STORED');
        await expect(
          new S3ObjectStorage(storageConfig()).delete(o.object_key),
        ).rejects.toBeDefined();
      } finally {
        await f.dispose();
      }
    });
    test('real Nest graph serves authenticated synthetic media and keeps incomplete inference readiness closed', async () => {
      const f = await createEffectsFixture();
      let runtime:
        | Awaited<ReturnType<typeof createInactiveRuntime>>
        | undefined;
      try {
        runtime = await createInactiveRuntime({
          confirmation: 'isolated-wp2-only',
          profile: 'wp2-runtime',
          database: f.database(),
          metadata: f.database('reference', undefined, {
            APPLICATION_PG_POOL_MAX: '1',
          }),
          authority: f.authority(),
          key: f.key,
          dataTimelineId: M4B_TIMELINE,
          generation: '1',
          objectStorage: storageConfig(),
        });
        const a = await runtime.allocation.guest(
            randomUUID(),
            randomBytes(32).toString('hex'),
          ),
          bearer = 'Bearer ' + a.access_token,
          http = () => request(runtime!.app.getHttpServer()),
          file = await raster();
        const posted = await http()
          .post('/community/posts')
          .set('Authorization', bearer)
          .set('X-Client-Protocol', '2')
          .set('X-Data-Timeline', M4B_TIMELINE)
          .set('X-Idempotency-Key', randomUUID())
          .field('learningLanguage', 'English')
          .field('text', 'Real isolated image')
          .attach('image', file.buffer, 'synthetic.png');
        expect(posted.status).toBe(201);
        const o = (
          await f.appRoot.query<StoredImage>('SELECT * FROM lc_app.wp2_objects')
        ).rows[0];
        await http().get(o.public_url).expect(401);
        const read = await http()
          .get(o.public_url)
          .set('Authorization', bearer)
          .expect(200);
        expect(read.headers['content-type']).toContain('image/png');
        expect(read.headers['cache-control']).toBe('private, no-store');
        const ready = await http().get('/health/ready').expect(503);
        expect(ready.body as unknown).toMatchObject({
          checks: { inference: 'pending' },
        });
      } finally {
        await runtime?.app.close();
        await f.dispose();
      }
    });
    test('real S3 rejects cross-namespace and cross-bucket reads and writes, and immutable overwrite', async () => {
      const c = storageConfig(),
        s = new S3ObjectStorage(c),
        name = randomUUID() + '.png',
        key = objectKey(c, M4B_TIMELINE, 1, name),
        file = await raster();
      const info = await s.createImmutable(key, file.buffer, 'image/png');
      expect((await s.read(key, info.version)).equals(file.buffer)).toBe(true);
      await expect(
        s.createImmutable(key, file.buffer, 'image/png'),
      ).rejects.toBeDefined();
      const cross = new S3ObjectStorage({
        ...c,
        bucket: 'language-coach-wp2-b',
        namespace: 'wp2-objects-b',
      });
      await expect(
        cross.createImmutable(
          objectKey(cross.config, M4B_TIMELINE, 1, name),
          file.buffer,
          'image/png',
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        cross.request('GET', 'control/identity.json'),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        s.request(
          'GET',
          'wp2-objects-b/synthetic-m4b/' + M4B_TIMELINE + '/1/' + name,
        ),
      ).rejects.toMatchObject({ status: 403 });
    });
  },
);

function tokenFrom(response: { body: unknown }): string {
  const body = response.body as { access_token?: unknown };
  if (typeof body.access_token !== 'string') throw Error('TOKEN_REQUIRED');
  return body.access_token;
}

(process.env.WP2_OBJECT_ACCESS_KEY ? describe : describe.skip)(
  'WP2 full provider compatibility',
  () => {
    test('WP2 successor preserves the complete Mongo-compatible HTTP journey without inference simulation', async () => {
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
      const f = await createEffectsFixture();
      let runtime:
        | Awaited<ReturnType<typeof createInactiveRuntime>>
        | undefined;
      try {
        const deps = f.dependencies(storageConfig());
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
        const input = {
            name: 'WP2 journey',
            email: randomUUID() + '@example.invalid',
            password: randomBytes(20).toString('hex'),
          },
          q = { key: randomUUID(), secret: randomBytes(32).toString('hex') };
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
        await http().get('/compatibility').expect(200);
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
        await http().get('/users/me').set(headers).expect(200);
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
          (completed.body as { data: { userId: string; xpEarned: number } })
            .data,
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
        await http()
          .post('/auth/guest')
          .set({
            'X-Client-Protocol': '2',
            'X-Data-Timeline': M4B_TIMELINE,
            'X-Idempotency-Key': randomUUID(),
            'X-Allocation-Token': randomBytes(32).toString('hex'),
          })
          .send({})
          .expect(201);
      } finally {
        await runtime?.app.close();
        await f.dispose();
      }
    });
  },
);
