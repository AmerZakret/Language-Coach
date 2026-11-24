import type { EffectOperation } from './effect-journal';
// REAL isolated PG/authority/witness/S3/native Whisper; no model transport mock.
import { createEffectsFixture } from './effects-runtime.test-support';
import {
  EffectsSpeech,
  type SpeechEffectConfiguration,
} from './effects-speech';
import { ASR_MODEL_ID } from './isolated-authority';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fork } from 'node:child_process';
import { resolve } from 'node:path';
import { stopCoordinationWorker } from './coordination-fault.test-support';
import { createInactiveRuntime } from './inactive-runtime';
import { M4B_TIMELINE } from './coordination-test-support';
import { JwtService } from '@nestjs/jwt';
import { inactiveJwtScope } from './inactive-runtime-contract';
import request from 'supertest';
import type { ObjectConfig } from '../community/object-storage';
import { EffectsMedia } from './effects-media';
import sharp from 'sharp';
import { captureClosePlan } from './isolated-coordination-contract';
import { Client } from 'pg';

jest.setTimeout(90000);
const speechConfig = (): SpeechEffectConfiguration => ({
  endpoint: 'http://pronunciation:8001',
  serviceToken: process.env.WP2_ASR_SERVICE_TOKEN!,
  binding: process.env.WP2_ASR_BINDING!,
  model: ASR_MODEL_ID,
  timeoutMs: 35000,
});
const dto = {
  targetText: 'Hello. I am learning English. This is a synthetic speech test.',
  targetLanguage: 'en',
};
const file = () =>
  ({
    buffer: readFileSync('/asr-synthetic.wav'),
    mimetype: 'audio/wav',
  }) as Express.Multer.File;
const store = (): ObjectConfig => ({
  endpoint: 'http://object-store:8333',
  bucket: 'language-coach-wp2-a',
  namespace: 'wp2-objects-a',
  environment: 'synthetic-m4b',
  storageIdentity: 'wp2-object-store',
  accessKey: process.env.WP2_OBJECT_ACCESS_KEY!,
  secretKey: process.env.WP2_OBJECT_SECRET_KEY!,
  timeout: 3000,
});
type Fixture = Awaited<ReturnType<typeof createEffectsFixture>>;
function worker(
  f: Fixture,
  bearer: string,
  operation: string,
  speechPause?: string,
) {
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
    value?: unknown;
    status?: number;
    code?: string;
    category?: string;
  }[] = [];
  child.on('message', (m) => messages.push(m as (typeof messages)[number]));
  const witness = f.w.config();
  child.send({
    action: 'asr',
    applicationUri: f.appConfig('runtime').connectionString,
    identity: f.appIdentity,
    authorityUri: f.authorityConfig().connectionString,
    witness: { ...witness, connectionString: witness.connectionString },
    key: f.key,
    bearer,
    operation,
    speech: speechConfig(),
    speechPause,
  });
  return {
    child,
    wait: async (event: string) => {
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const found = messages.find((m) => m.event === event);
        if (found) return found;
        if (
          messages.some(
            (m) =>
              m.event === 'ERROR' ||
              (m.event === 'DENIED' && event !== 'DENIED'),
          ) ||
          child.exitCode !== null ||
          child.signalCode !== null
        )
          throw Error(
            'ASR_WORKER_FAILED_' +
              event +
              '_' +
              messages
                .map(
                  (m) =>
                    m.event + ':' + (m.category ?? '') + ':' + (m.code ?? ''),
                )
                .join(','),
          );
        await new Promise((r) => setTimeout(r, 10));
      }
      throw Error('ASR_WORKER_TIMEOUT_' + event);
    },
  };
}
describe('WP2 REAL durable native ASR and bounded recovery', () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await createEffectsFixture();
  });
  afterAll(async () => {
    await f?.dispose();
  });
  async function actor() {
    const a = await f
      .allocator()
      .guest(randomUUID(), randomBytes(32).toString('hex'));
    return { ...a, bearer: 'Bearer ' + a.access_token };
  }
  async function row(owner: string, key: string) {
    return (
      await f.appRoot.query<EffectOperation>(
        'SELECT * FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND operation_id=$2',
        [owner, key],
      )
    ).rows[0];
  }

  test('actual Whisper speech, PostgreSQL result and completion survive a new executor', async () => {
    const a = await actor(),
      key = randomUUID(),
      e = new EffectsSpeech(f.journal(), speechConfig(), 'isolated-wp2-only');
    try {
      await e.checkAvailability();
      const result = (await e.assess(a.bearer, key, file(), dto)) as {
        recognizedText: string;
        provider: string;
      };
      expect(result.provider).toBe('faster_whisper_local');
      expect(result.recognizedText.toLowerCase()).toMatch(
        /learning|english|synthetic/,
      );
      expect((await row(a.user.id, key)).state).toBe('COMPLETE');
      e.close();
      const closedKey = randomUUID();
      await expect(
        e.assess(a.bearer, closedKey, file(), dto),
      ).rejects.toMatchObject({ category: 'SHUTDOWN' });
      expect(await row(a.user.id, closedKey)).toBeUndefined();
      const restarted = new EffectsSpeech(
        f.journal(),
        speechConfig(),
        'isolated-wp2-only',
      );
      try {
        expect(await restarted.assess(a.bearer, key, file(), dto)).toEqual(
          result,
        );
      } finally {
        restarted.close();
      }
      const operation = await row(a.user.id, key),
        receipt = (operation.result as { receipt: Record<string, string> })
          .receipt;
      const label = process.env.WP2_EVIDENCE_LABEL;
      if (!label || !/^[a-z0-9-]+$/.test(label))
        throw Error('EVIDENCE_LABEL_REQUIRED');
      writeFileSync(
        '/results/' + label + '-native-restart-proof.json',
        JSON.stringify({
          spec: {
            id: receipt.id,
            tenant: receipt.tenant,
            owner: receipt.owner,
            request: receipt.request,
            audio: receipt.audio,
            timeline: receipt.timeline,
            generation: receipt.generation,
          },
          receipt,
          model: ASR_MODEL_ID,
        }),
        { flag: 'wx' },
      );
    } finally {
      e.close();
    }
  });

  test.each([
    'before-native',
    'after-native',
    'before-result',
    'after-result',
  ] as const)(
    'independent process death at %s recovers the exact operation and replays once',
    async (pause) => {
      const a = await actor(),
        key = randomUUID(),
        w = worker(f, a.bearer, key, pause),
        event = {
          'before-native': 'BEFORE_NATIVE',
          'after-native': 'NATIVE_RESULT',
          'before-result': 'BEFORE_RESULT',
          'after-result': 'AFTER_RESULT',
        }[pause];
      try {
        await w.wait('READY');
        w.child.send('GO');
        const reached = await w.wait(event);
        if (pause === 'after-native') expect(reached.status).toBe(200);
        await stopCoordinationWorker(w.child);
        const before = await row(a.user.id, key);
        expect(before.state).toBe(
          pause === 'after-result' ? 'RESULT' : 'DISPATCHED',
        );
        expect((await f.operator.snapshot()).orphan_effect_count).toBe('1');
        const retry = worker(f, a.bearer, key);
        try {
          await retry.wait('READY');
          retry.child.send('GO');
          const r = await retry.wait('RESULT');
          expect((r.value as { provider: string }).provider).toBe(
            'faster_whisper_local',
          );
        } finally {
          await stopCoordinationWorker(retry.child);
        }
        const after = await row(a.user.id, key);
        expect(after.id).toBe(before.id);
        expect(after.state).toBe('COMPLETE');
        const counts = await f.authorityRoot.query<{ n: number }>(
          'SELECT count(*)::int n FROM timeline_authority.wp2_inference_intents WHERE operation_id=$1',
          [before.id],
        );
        expect(counts.rows[0].n).toBe(1);
        expect((await f.operator.snapshot()).orphan_effect_count).toBe('0');
        const fresh = new EffectsSpeech(
          f.journal(),
          speechConfig(),
          'isolated-wp2-only',
        );
        try {
          expect(await fresh.assess(a.bearer, key, file(), dto)).toEqual(
            (after.result as { assessment: unknown }).assessment,
          );
        } finally {
          fresh.close();
        }
      } finally {
        await stopCoordinationWorker(w.child);
      }
    },
  );

  test('concurrent independent retries cannot steal a live native owner or publish conflicting results', async () => {
    const a = await actor(),
      key = randomUUID(),
      first = worker(f, a.bearer, key, 'after-native');
    try {
      await first.wait('READY');
      first.child.send('GO');
      await first.wait('NATIVE_RESULT');
      const second = worker(f, a.bearer, key);
      try {
        await second.wait('READY');
        second.child.send('GO');
        await second.wait('DENIED');
      } finally {
        await stopCoordinationWorker(second.child);
      }
      expect((await row(a.user.id, key)).state).toBe('DISPATCHED');
      first.child.send('RELEASE');
      await first.wait('RESULT');
      expect((await row(a.user.id, key)).state).toBe('COMPLETE');
      const events = await f.appRoot.query(
        'SELECT state,count(*)::int n FROM lc_app.wp2_effect_events WHERE effect_id=$1 GROUP BY state',
        [(await row(a.user.id, key)).id],
      );
      expect(events.rows.every((r: { n: number }) => r.n === 1)).toBe(true);
    } finally {
      await stopCoordinationWorker(first.child);
    }
  });

  test('actual native receipt endpoint rejects bad service authentication and conflicting job ownership', async () => {
    const a = await actor(),
      key = randomUUID(),
      e = new EffectsSpeech(f.journal(), speechConfig(), 'isolated-wp2-only');
    try {
      await e.assess(a.bearer, key, file(), dto);
      const r = (
        (await row(a.user.id, key)).result as {
          receipt: Record<string, string>;
        }
      ).receipt;
      const headers = Object.fromEntries(
        [
          'id',
          'tenant',
          'owner',
          'request',
          'audio',
          'timeline',
          'generation',
        ].map((k) => ['x-asr-' + (k === 'id' ? 'job-id' : k), r[k]]),
      );
      const url = 'http://pronunciation:8001/jobs/' + r.id;
      expect(
        (await fetch(url, { headers, signal: AbortSignal.timeout(3000) }))
          .status,
      ).toBe(401);
      expect(
        (
          await fetch(url, {
            headers: {
              ...headers,
              'X-Service-Token': speechConfig().serviceToken,
              'x-asr-owner': 'f'.repeat(64),
            },
            signal: AbortSignal.timeout(3000),
          })
        ).status,
      ).toBe(409);
      const missingIdentity = new FormData();
      missingIdentity.append(
        'audio',
        new Blob([new Uint8Array(file().buffer)], { type: 'audio/wav' }),
        'speech.wav',
      );
      missingIdentity.append('language', 'en');
      expect(
        (
          await fetch('http://pronunciation:8001/transcribe', {
            method: 'POST',
            body: missingIdentity,
            headers: { 'X-Service-Token': speechConfig().serviceToken },
            signal: AbortSignal.timeout(3000),
          })
        ).status,
      ).toBe(400);
    } finally {
      e.close();
    }
  });

  test('authority rejects cross-kind operation collisions and ambiguous restored identities', async () => {
    const g = await createEffectsFixture(),
      e = new EffectsSpeech(g.journal(), speechConfig(), 'isolated-wp2-only');
    const a = await g
        .allocator()
        .guest(randomUUID(), randomBytes(32).toString('hex')),
      bearer = ['Bearer', a.access_token].join(' '),
      key = randomUUID();
    const reader = new Client({
      connectionString: g.authorityConfig().connectionString,
      statement_timeout: 2000,
    });
    try {
      await e.assess(bearer, key, file(), dto);
      const operation = (
          await g.appRoot.query<EffectOperation>(
            'SELECT * FROM lc_app.wp2_effect_operations WHERE operation_id=$1',
            [key],
          )
        ).rows[0],
        s = await g.operator.snapshot();
      await reader.connect();
      const ownerHash = createHash('sha256')
        .update(operation.tenant + ':' + operation.owner_id)
        .digest('hex');
      await expect(
        reader.query(
          'SELECT timeline_authority.wp2_begin_upload($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',
          [
            s.environment,
            s.storage_identity,
            s.timeline_id,
            s.generation,
            randomUUID(),
            operation.id,
            ownerHash,
            operation.request_sha256,
            JSON.stringify({ ownerHash }),
          ],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      expect(
        (
          await g.authorityRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM timeline_authority.file_effects',
          )
        ).rows[0].n,
      ).toBe(1);
      // Explicit privileged partial-restore corruption, confined to this new
      // fixture. No runtime gains a history rewrite or corruption capability.
      await g.authorityRoot.query(
        "INSERT INTO timeline_authority.wp2_upload_intents(effect_id,operation_id,owner_hash,request_hash,record) SELECT effect_id,operation_id,owner_hash,request_hash,'{}'::jsonb FROM timeline_authority.wp2_inference_intents WHERE operation_id=$1",
        [operation.id],
      );
      await expect(e.assess(bearer, key, file(), dto)).rejects.toMatchObject({
        code: '23514',
      });
      expect(
        (
          await g.appRoot.query<{ state: string }>(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows,
      ).toEqual([{ state: 'COMPLETE' }]);
    } finally {
      e.close();
      await reader.end().catch(() => undefined);
      await g.dispose();
    }
  });

  test('multiple orphaned jobs reconcile durable observations without bypassing normal transaction fences', async () => {
    const a = await actor(),
      b = await actor(),
      ka = randomUUID(),
      kb = randomUUID();
    const wa = worker(f, a.bearer, ka, 'before-native'),
      wb = worker(f, b.bearer, kb, 'before-native');
    try {
      await wa.wait('READY');
      await wb.wait('READY');
      wa.child.send('GO');
      await wa.wait('BEFORE_NATIVE');
      wb.child.send('GO');
      await wb.wait('BEFORE_NATIVE');
      await stopCoordinationWorker(wa.child);
      await stopCoordinationWorker(wb.child);
      expect((await f.operator.snapshot()).orphan_effect_count).toBe('2');
      const ea = new EffectsSpeech(
          f.journal(),
          speechConfig(),
          'isolated-wp2-only',
        ),
        eb = new EffectsSpeech(
          f.journal(),
          speechConfig(),
          'isolated-wp2-only',
        );
      try {
        // The first pass stores external truth but cannot commit the app while
        // another orphan remains. No normal WriteTx bypass is introduced.
        await expect(ea.assess(a.bearer, ka, file(), dto)).rejects.toThrow();
        expect((await row(a.user.id, ka)).state).toBe('DISPATCHED');
        expect((await f.operator.snapshot()).orphan_effect_count).toBe('1');
        await eb.assess(b.bearer, kb, file(), dto);
        await ea.assess(a.bearer, ka, file(), dto);
        expect((await row(a.user.id, ka)).state).toBe('COMPLETE');
        expect((await row(b.user.id, kb)).state).toBe('COMPLETE');
        expect((await f.operator.snapshot()).orphan_effect_count).toBe('0');
      } finally {
        ea.close();
        eb.close();
      }
    } finally {
      await stopCoordinationWorker(wa.child);
      await stopCoordinationWorker(wb.child);
    }
  });

  test('tenant JWT, expired identity, conflicting audio/input and missing file fail before native dispatch', async () => {
    const a = await actor(),
      key = randomUUID(),
      e = new EffectsSpeech(f.journal(), speechConfig(), 'isolated-wp2-only');
    try {
      const result = await e.assess(a.bearer, key, file(), dto);
      await expect(
        e.assess(a.bearer, key, file(), { ...dto, targetText: 'different' }),
      ).rejects.toThrow();
      await expect(
        e.assess(
          a.bearer,
          key,
          { ...file(), buffer: Buffer.from('different') },
          dto,
        ),
      ).rejects.toThrow();
      await expect(
        e.assess(
          a.bearer,
          randomUUID(),
          undefined as unknown as Express.Multer.File,
          dto,
        ),
      ).rejects.toThrow();
      const scope = inactiveJwtScope({
        ...f.appIdentity,
        databaseInstanceId: randomUUID(),
      });
      const foreign = new JwtService({ secret: f.key }).sign(
        { sub: a.user.id },
        { ...scope, algorithm: 'HS256', expiresIn: '1h' },
      );
      await expect(
        e.assess('Bearer ' + foreign, key, file(), dto),
      ).rejects.toThrow();
      const expired = new JwtService({ secret: f.key }).sign(
        { sub: a.user.id },
        {
          ...inactiveJwtScope(f.appIdentity),
          algorithm: 'HS256',
          expiresIn: -1,
        },
      );
      await expect(
        e.assess('Bearer ' + expired, key, file(), dto),
      ).rejects.toThrow();
      expect(await e.assess(a.bearer, key, file(), dto)).toEqual(result);
    } finally {
      e.close();
    }
  });

  test('unavailable native capability preserves durable uncertainty and recovery does not fabricate completion', async () => {
    const a = await actor(),
      key = randomUUID(),
      e = new EffectsSpeech(
        f.journal(),
        { ...speechConfig(), serviceToken: randomBytes(32).toString('hex') },
        'isolated-wp2-only',
      );
    try {
      await expect(e.assess(a.bearer, key, file(), dto)).rejects.toThrow();
      expect((await row(a.user.id, key)).state).toBe('DISPATCHED');
    } finally {
      e.close();
    }
    const recovered = new EffectsSpeech(
      f.journal(),
      speechConfig(),
      'isolated-wp2-only',
    );
    try {
      await recovered.assess(a.bearer, key, file(), dto);
      expect((await row(a.user.id, key)).state).toBe('COMPLETE');
    } finally {
      recovered.close();
    }
  });

  test.each(['close', 'stop'] as const)(
    'readiness revalidates %s after a real provider probe completes',
    async (mode) => {
      // Dedicated fixture: closing it must not change the surrounding ASR journey.
      const isolated = await createEffectsFixture();
      const runtime = await createInactiveRuntime({
        ...isolated.dependencies(store()),
        speechInference: speechConfig(),
        textInference: {
          provider: 'gemini',
          model: 'gemini-3.1-flash-lite',
          apiKey: randomBytes(24).toString('hex'),
          timeoutMs: 1000,
          maxOutputTokens: 512,
        },
      });
      const native = global.fetch;
      let reached!: () => void, release!: () => void;
      const observed = new Promise<void>((r) => {
        reached = r;
      });
      const held = new Promise<void>((r) => {
        release = r;
      });
      let armed = true;
      global.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await native(...args);
        if (armed && args[0] === 'http://pronunciation:8001/health/ready') {
          armed = false;
          reached();
          await held;
        }
        return response;
      };
      let refresh: Promise<void> | undefined;
      try {
        refresh = runtime.refresh();
        await Promise.race([
          observed,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error('PROBE_BARRIER_TIMEOUT')),
              10000,
            ).unref(),
          ),
        ]);
        if (mode === 'close')
          await isolated.coordinator.control(await isolated.closePlan());
        else runtime.readiness.stop();
        release();
        await refresh;
        expect(runtime.readiness.snapshot().status).toBe('not_ready');
        expect(
          (await request(runtime.app.getHttpServer()).get('/health/ready'))
            .status,
        ).toBe(503);
      } finally {
        release();
        await refresh?.catch(() => undefined);
        global.fetch = native;
        await runtime.app.close();
        await isolated.dispose();
      }
    },
  );

  test('actual Nest ASR route and readiness use the shared graph; missing capability remains unavailable', async () => {
    const dependencies = f.dependencies(store()),
      runtime = await createInactiveRuntime({
        ...dependencies,
        speechInference: speechConfig(),
        textInference: {
          provider: 'gemini',
          model: 'gemini-3.1-flash-lite',
          apiKey: randomBytes(24).toString('hex'),
          timeoutMs: 1000,
          maxOutputTokens: 512,
        },
      });
    try {
      const a = await actor(),
        key = randomUUID();
      const result = await request(runtime.app.getHttpServer())
        .post('/pronunciation/assess')
        .set('Authorization', a.bearer)
        .set('X-Idempotency-Key', key)
        .set('X-Client-Protocol', '2')
        .set('X-Data-Timeline', M4B_TIMELINE)
        .field('targetText', dto.targetText)
        .field('targetLanguage', 'en')
        .attach('audio', file().buffer, {
          filename: 'speech.wav',
          contentType: 'audio/wav',
        });
      expect(result.status).toBe(201);
      expect((result.body as Record<string, unknown>).provider).toBe(
        'faster_whisper_local',
      );
      await runtime.refresh();
      const ready = await request(runtime.app.getHttpServer()).get(
        '/health/ready',
      );
      expect(ready.status).toBe(200);
      expect((ready.body as Record<string, unknown>).status).toBe('ready');
      // Readiness validates configured text capability, not external quota/uptime.
      expect(
        (ready.body as { checks: { inference: string } }).checks.inference,
      ).toBe('ok');
      const duplicate = await request(runtime.app.getHttpServer())
        .post('/pronunciation/assess')
        .set('Authorization', a.bearer)
        .set('X-Idempotency-Key', key)
        .set('X-Client-Protocol', '2')
        .set('X-Data-Timeline', M4B_TIMELINE)
        .field('targetText', dto.targetText)
        .field('targetLanguage', 'en')
        .attach('audio', file().buffer, {
          filename: 'speech.wav',
          contentType: 'audio/wav',
        });
      expect(duplicate.status).toBe(201);
      expect(duplicate.body).toEqual(result.body);
    } finally {
      await runtime.app.close();
    }
    const incomplete = await createInactiveRuntime(f.dependencies(store()));
    try {
      expect(
        (await request(incomplete.app.getHttpServer()).get('/health/ready'))
          .status,
      ).toBe(503);
    } finally {
      await incomplete.app.close();
    }
  });

  test('a restarted Nest process admits only the owned exact recovery route while orphaned', async () => {
    const a = await actor(),
      key = randomUUID(),
      w = worker(f, a.bearer, key, 'after-native');
    await w.wait('READY');
    w.child.send('GO');
    await w.wait('NATIVE_RESULT');
    await stopCoordinationWorker(w.child);
    const runtime = await createInactiveRuntime({
      ...f.dependencies(store()),
      speechInference: speechConfig(),
    });
    try {
      expect(
        (await request(runtime.app.getHttpServer()).get('/health/ready'))
          .status,
      ).toBe(503);
      expect(
        (
          await request(runtime.app.getHttpServer())
            .get('/users/me')
            .set('Authorization', a.bearer)
        ).status,
      ).not.toBe(200);
      const denied = await request(runtime.app.getHttpServer())
        .post('/pronunciation/assess')
        .set('Authorization', a.bearer)
        .set('X-Idempotency-Key', randomUUID())
        .set('X-Client-Protocol', '2')
        .set('X-Data-Timeline', M4B_TIMELINE)
        .field('targetText', dto.targetText)
        .field('targetLanguage', 'en')
        .attach('audio', file().buffer, {
          filename: 'speech.wav',
          contentType: 'audio/wav',
        });
      expect(denied.status).not.toBe(201);
      const replay = await request(runtime.app.getHttpServer())
        .post('/pronunciation/assess')
        .set('Authorization', a.bearer)
        .set('X-Idempotency-Key', key)
        .set('X-Client-Protocol', '2')
        .set('X-Data-Timeline', M4B_TIMELINE)
        .field('targetText', dto.targetText)
        .field('targetLanguage', 'en')
        .attach('audio', file().buffer, {
          filename: 'speech.wav',
          contentType: 'audio/wav',
        });
      expect(replay.status).toBe(201);
      expect((await row(a.user.id, key)).state).toBe('COMPLETE');
    } finally {
      await runtime.app.close();
      await stopCoordinationWorker(w.child);
    }
  });

  test('real retained media and completed native effects survive same-lineage CLOSE/OPEN without enabling deletion', async () => {
    const a = await actor(),
      e = new EffectsMedia(f.journal(), store(), 'isolated-wp2-only'),
      image = await sharp({
        create: { width: 2, height: 2, channels: 3, background: '#356789' },
      })
        .png()
        .toBuffer();
    const post = (await e.createPost(
      a.bearer,
      randomUUID(),
      'en',
      'Synthetic retained image',
      {
        buffer: image,
        mimetype: 'image/png',
        originalname: 'synthetic.png',
        size: image.length,
      } as Express.Multer.File,
    )) as { imageUrl: string };
    const snapshot = await f.operator.snapshot(),
      control = await f.appRoot.query<{ control_version: string }>(
        'SELECT control_version FROM lc_app.application_timeline_control',
      );
    await f.coordinator.control(
      captureClosePlan({
        ...f.source,
        intentId: randomUUID(),
        coordinatorId: randomUUID(),
        appEventId: randomUUID(),
        expectedRevision: snapshot.revision,
        expectedControlVersion: control.rows[0].control_version,
      }),
    );
    expect((await f.operator.snapshot()).mode).toBe('CLOSED');
    await f.coordinator.control(await f.resume.plan());
    expect((await f.operator.snapshot()).mode).toBe('OPEN');
    expect(
      (await e.read(a.bearer, post.imageUrl)).buffer.length,
    ).toBeGreaterThan(0);
    const objects = await f.appRoot.query<{ id: string }>(
      'SELECT id FROM lc_app.wp2_objects WHERE public_url=$1',
      [post.imageUrl],
    );
    await expect(
      e.exclude(a.bearer, objects.rows[0].id, randomUUID(), 'a'.repeat(64)),
    ).rejects.toThrow();
    expect(createHash('sha256').update(image).digest('hex')).toHaveLength(64);
  });
});
