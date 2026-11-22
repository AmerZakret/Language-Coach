// Separate opt-in LIVE entrypoint. Never collected by Jest or normal bootstrap.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createEffectsFixture } from './effects-runtime.test-support';
import {
  EffectsInference,
  type GeminiEffectConfiguration,
} from './effects-inference';
import { ProviderFailure } from '../operations/provider-client';
import { createInactiveRuntime } from './inactive-runtime';
import type { ObjectConfig } from '../community/object-storage';
import request from 'supertest';
import { M4B_TIMELINE } from './coordination-test-support';

async function main() {
  assert.equal(process.env.APPLICATION_PG_DISPOSABLE, 'true');
  assert.notEqual(process.env.NODE_ENV, 'production');
  let input = '';
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (Buffer.byteLength(input) > 2048) throw Error('INPUT_LIMIT');
  }
  const secret = JSON.parse(input) as {
    apiKey: string;
    objectStorage?: ObjectConfig;
  };
  input = '';
  assert.equal(typeof secret.apiKey, 'string');
  assert(secret.apiKey);
  const config: GeminiEffectConfiguration = {
    provider: 'gemini',
    model: 'gemini-3.1-flash-lite',
    apiKey: secret.apiKey,
    timeoutMs: 15000,
    maxOutputTokens: 512,
  };
  secret.apiKey = '';
  const native = global.fetch;
  const requests: {
    status?: number;
    inputTokens?: number;
    outputTokens?: number;
    thinkingTokens?: number;
    elapsedMs?: number;
  }[] = [];
  const checks: string[] = [];
  global.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const address = url instanceof Request ? url.url : String(url);
    if (new URL(address).hostname === 'object-store') {
      assert.equal(new URL(address).origin, 'http://object-store:8333');
      return await native(url, init);
    }
    // Positive endpoint/model allowlist and hard per-session budget. No mocks.
    assert.equal(
      url instanceof Request ? url.url : String(url),
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
    );
    assert(init && typeof init.body === 'string');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(
      (
        JSON.parse(init.body) as {
          generationConfig: { maxOutputTokens: number };
        }
      ).generationConfig.maxOutputTokens,
      512,
    );
    assert(
      requests.length < (process.argv[2] === 'recovery' ? 1 : 4),
      'REQUEST_BUDGET_EXHAUSTED',
    );
    const request: (typeof requests)[number] = {};
    requests.push(request);
    const start = Date.now(),
      response = await native(url, init);
    request.status = response.status;
    if (response.ok) {
      const data = (await response.clone().json()) as {
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
        };
      };
      const usage = data.usageMetadata;
      for (const [key, value] of [
        ['inputTokens', usage?.promptTokenCount],
        ['outputTokens', usage?.candidatesTokenCount],
        ['thinkingTokens', usage?.thoughtsTokenCount],
      ] as const)
        if (Number.isSafeInteger(value) && value! >= 0) request[key] = value;
    }
    request.elapsedMs = Date.now() - start;
    return response;
  };
  const f = await createEffectsFixture(),
    engines: EffectsInference[] = [];
  const engine = () => {
    const e = new EffectsInference(f.journal(), config, 'isolated-wp2-only');
    engines.push(e);
    return e;
  };
  let failure: string | undefined;
  let runtime: Awaited<ReturnType<typeof createInactiveRuntime>> | undefined;
  try {
    if (process.argv[2] === 'recovery') {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = ['Bearer', a.access_token].join(' '),
        operation = randomUUID();
      const journal = f.journal(),
        result = journal.result.bind(journal) as typeof journal.result;
      // Real external result has been fsynced in the authority when this
      // deliberately interrupted application handoff is reached.
      journal.result = () =>
        Promise.reject(Error('SYNTHETIC_PERSISTENCE_INTERRUPTION'));
      const e = new EffectsInference(journal, config, 'isolated-wp2-only');
      engines.push(e);
      const input = {
        topic: 'Synthetic test',
        text: 'I learn English every day.',
        language: 'en',
        targetLanguage: 'en',
      };
      await assert.rejects(e.writing(bearer, operation, input));
      assert.equal(requests.length, 1);
      assert.equal((await f.operator.snapshot()).orphan_effect_count, '1');
      assert.equal(
        (
          await f.appRoot.query<{ state: string }>(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows[0].state,
        'DISPATCHED',
      );
      journal.result = result;
      const recovered = await engine().writing(bearer, operation, input);
      assert(recovered && typeof recovered === 'object');
      assert.deepEqual(
        await engine().writing(bearer, operation, input),
        recovered,
      );
      assert.equal(requests.length, 1);
      assert.equal((await f.operator.snapshot()).orphan_effect_count, '0');
      assert.equal(
        (
          await f.appRoot.query<{ state: string }>(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows[0].state,
        'COMPLETE',
      );
      checks.push(
        'ONE_REAL_GENERATION_AUTHORITY_RESULT_APP_INTERRUPTION_RECOVERY_WITHOUT_REDISPATCH',
      );
    } else if (process.argv[2] === 'http') {
      assert(secret.objectStorage);
      runtime = await createInactiveRuntime({
        ...f.dependencies(secret.objectStorage),
        textInference: config,
      });
      const a = await runtime.allocation.guest(
        randomUUID(),
        randomBytes(32).toString('hex'),
      );
      const http = () => request(runtime!.app.getHttpServer()),
        headers = {
          Authorization: ['Bearer', a.access_token].join(' '),
          'X-Client-Protocol': '2',
          'X-Data-Timeline': M4B_TIMELINE,
        };
      const message = {
          message: 'Hello, I am learning English.',
          language: 'en',
          targetLanguage: 'en',
        },
        chatKey = randomUUID();
      const chat = await http()
        .post('/ai-coach/chat')
        .set(headers)
        .set('X-Idempotency-Key', chatKey)
        .send(message)
        .expect(201);
      assert.deepEqual(
        (
          await http()
            .post('/ai-coach/chat')
            .set(headers)
            .set('X-Idempotency-Key', chatKey)
            .send(message)
            .expect(201)
        ).body as unknown,
        chat.body as unknown,
      );
      checks.push('REAL_HTTP_CHAT_GENERATED_PERSISTED_REPLAY');
      await http()
        .post('/ai-coach/writing-check')
        .set(headers)
        .set('X-Idempotency-Key', randomUUID())
        .send({
          topic: 'A synthetic study day',
          text: 'I study English every day. I like books.',
          language: 'en',
          targetLanguage: 'en',
        })
        .expect(201);
      checks.push('REAL_HTTP_WRITING_PARSED_AND_PERSISTED');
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
      checks.push('REAL_HTTP_CARD_CREATED_AND_PERSISTED');
      await http()
        .put('/flashcards/' + id)
        .set(headers)
        .set('X-Idempotency-Key', randomUUID())
        .send({ note: 'Synthetic validation note' })
        .expect(200);
      checks.push('REAL_HTTP_CARD_UPDATED_AND_PERSISTED');
      await http().get('/health/ready').expect(503);
      checks.push('INCOMPLETE_PRONUNCIATION_READINESS_REMAINS_DISABLED');
    } else {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = 'Bearer ' + a.access_token;
      const chatKey = randomUUID(),
        message = {
          message: 'Hello, I am learning English.',
          language: 'en' as const,
          targetLanguage: 'en',
        };
      const chat = await engine().chat(bearer, chatKey, message);
      assert.deepEqual(await engine().chat(bearer, chatKey, message), chat);
      checks.push('CHAT_GENERATED_PERSISTED_RESTART_REPLAY');
      const writingKey = randomUUID(),
        writing = {
          topic: 'A synthetic study day',
          text: 'I study English every day. I like books.',
          language: 'en',
          targetLanguage: 'en',
        };
      const evaluation = await engine().writing(bearer, writingKey, writing);
      assert.deepEqual(
        await engine().writing(bearer, writingKey, writing),
        evaluation,
      );
      checks.push('WRITING_PARSED_PERSISTED_RESTART_REPLAY');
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
      assert.deepEqual(
        await engine().flashcard(bearer, cardKey, command),
        card,
      );
      checks.push('CARD_CREATED_PERSISTED_RESTART_REPLAY');
      const id = (card as { _id: string })._id;
      await engine().flashcard(bearer, randomUUID(), {
        type: 'update-flashcard',
        id,
        input: { note: 'Synthetic validation note' },
      });
      checks.push('CARD_UPDATE_GENERATED_PERSISTED');
    }
    const rows = await f.appRoot.query<{ state: string }>(
      'SELECT state FROM lc_app.wp2_effect_operations',
    );
    const expected = process.argv[2] === 'recovery' ? 1 : 4;
    assert.equal(rows.rowCount, expected);
    assert(rows.rows.every((r) => r.state === 'COMPLETE'));
    const effects = await f.authorityRoot.query<{
      kind: string;
      status: string;
    }>('SELECT kind,status FROM timeline_authority.file_effects');
    assert.equal(effects.rowCount, expected);
    assert(
      effects.rows.every(
        (r) => r.kind === 'model-inference' && r.status === 'SETTLED',
      ),
    );
    checks.push('PG_COMPLETIONS_AND_INDEPENDENT_AUTHORITY_SETTLEMENTS');
    assert.equal(requests.length, expected);
  } catch (error) {
    failure =
      error instanceof ProviderFailure
        ? error.code
        : 'INTEGRATION_ASSERTION_OR_DATABASE_FAILURE';
    process.exitCode = 1;
  } finally {
    global.fetch = native;
    await runtime?.app.close();
    engines.forEach((e) => e.close());
    config.apiKey = '';
    await f.dispose();
    const inputTokens = requests.reduce((n, r) => n + (r.inputTokens ?? 0), 0),
      outputTokens = requests.reduce(
        (n, r) => n + (r.outputTokens ?? 0) + (r.thinkingTokens ?? 0),
        0,
      );
    console.log(
      JSON.stringify({
        format: 'LC-WP2-GEMINI-LIVE-1',
        evidence: 'REAL EXTERNAL GEMINI INFERENCE',
        model: config.model,
        entrypoint:
          process.argv[2] === 'http'
            ? 'ACTUAL_NEST_HTTP'
            : 'DIRECT_EFFECT_EXECUTOR',
        maxOutputTokensPerRequest: 512,
        requests,
        checks,
        failure,
        status: failure ? 'BLOCKED_OR_FAILED' : 'PASS',
        cost: {
          inputTokens,
          outputTokensIncludingThinking: outputTokens,
          estimatedStandardUsdUsingPreviouslyRecordedRates:
            (inputTokens * 0.25 + outputTokens * 1.5) / 1e6,
          currentPricingNotReverified: true,
          actualAccountTierAndChargeUnknown: true,
          billingNotModified: true,
        },
      }),
    );
  }
}
if (require.main === module)
  main().catch(() => {
    console.error('LIVE_GEMINI_INITIALIZATION_FAILED');
    process.exitCode = 1;
  });
