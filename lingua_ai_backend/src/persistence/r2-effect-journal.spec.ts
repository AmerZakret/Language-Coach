import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { objectConfig } from '../community/object-storage';
import type { EffectOperation } from './effect-journal';
import { R2EffectJournal, r2EffectJournalConfig } from './r2-effect-journal';

const endpoint = 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com';
const media = objectConfig({
  OBJECT_STORAGE_ENDPOINT: endpoint,
  OBJECT_STORAGE_REGION: 'auto',
  OBJECT_STORAGE_BUCKET: 'linguaai-media',
  OBJECT_STORAGE_NAMESPACE: 'community',
  OBJECT_STORAGE_IDENTITY: 'synthetic-r2-media',
  OBJECT_STORAGE_ACCESS_KEY: randomBytes(16).toString('hex'),
  OBJECT_STORAGE_SECRET_KEY: randomBytes(32).toString('hex'),
  TIMELINE_AUTHORITY_ENVIRONMENT: 'synthetic',
});
const env = {
  EFFECT_JOURNAL_ENDPOINT: endpoint,
  EFFECT_JOURNAL_REGION: 'auto',
  EFFECT_JOURNAL_BUCKET: 'linguaai-journal',
  EFFECT_JOURNAL_ACCESS_KEY: randomBytes(16).toString('hex'),
  EFFECT_JOURNAL_SECRET_KEY: randomBytes(32).toString('hex'),
  EFFECT_JOURNAL_HMAC_KEY: randomBytes(32).toString('hex'),
  READINESS_TIMEOUT_MS: 1000,
};
const config = r2EffectJournalConfig(env, media);
const operation: EffectOperation = {
  id: randomUUID(),
  tenant: 'synthetic-tenant',
  owner_id: randomBytes(12).toString('hex'),
  kind: 'chat',
  operation_id: 'synthetic-client-operation',
  request_sha256: randomBytes(32).toString('hex'),
  plan: { nested: { z: 1, a: 'PRIVATE_TEST_PROMPT' } },
  timeline_id: randomUUID(),
  generation: '1',
  state: 'DISPATCHED',
  dispatch_token: randomUUID(),
  result: null,
};
const root = '/linguaai-journal/effect-journal/v1/synthetic/';
const marker = root + 'identity.json';
const digest = (body: Buffer) =>
  createHash('sha256').update(body).digest('hex');
let server: Server;
let journal: R2EffectJournal;
let objects: Map<string, Buffer>;
let putPaths: string[];
let onPut: (path: string, body: Buffer) => number;
let getFailure: number;
let badMetadata: boolean;

beforeEach(async () => {
  objects = new Map();
  putPaths = [];
  getFailure = 0;
  badMetadata = false;
  onPut = (path, body) => {
    if (objects.has(path)) return 412;
    objects.set(path, body);
    return 200;
  };
  server = createServer((req, res) => {
    const path = req.url ?? '';
    if (
      !path.startsWith(root) ||
      !req.headers.authorization?.includes(
        `Credential=${env.EFFECT_JOURNAL_ACCESS_KEY}/`,
      ) ||
      !req.headers.authorization.includes('/auto/s3/aws4_request')
    )
      return res.writeHead(403).end();
    if (req.method === 'GET') {
      if (getFailure) return res.writeHead(getFailure).end();
      const object = objects.get(path);
      if (!object) return res.writeHead(404).end();
      return res
        .writeHead(200, {
          'content-type': 'application/json',
          'x-amz-meta-sha256':
            badMetadata && path !== marker ? 'invalid' : digest(object),
        })
        .end(object);
    }
    if (
      req.method !== 'PUT' ||
      req.headers['if-none-match'] !== '*' ||
      req.headers['content-type'] !== 'application/json' ||
      !req.headers.authorization.includes('if-none-match;')
    )
      return res.writeHead(400).end();
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.headers['x-amz-meta-sha256'] !== digest(body))
        return res.writeHead(400).end();
      putPaths.push(path);
      const status = onPut(path, body);
      if (!status) return req.socket.destroy();
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  journal = new R2EffectJournal({
    ...config,
    storage: {
      ...config.storage,
      endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    },
  });
  objects.set(marker, journal.identityRecord());
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('concurrent claims permit one dispatch and successful evidence contains only opaque digests', async () => {
  const claims = await Promise.all([
    journal.claim(operation),
    journal.claim(operation),
  ]);
  expect(claims.sort()).toEqual([false, true]);
  const result = { answer: 'PRIVATE_TEST_RESPONSE', other: ['synthetic'] };
  await journal.recordResult(operation, result);
  await journal.requireResult(
    { ...operation, plan: { nested: { a: 'PRIVATE_TEST_PROMPT', z: 1 } } },
    { other: ['synthetic'], answer: 'PRIVATE_TEST_RESPONSE' },
  );
  await expect(journal.claim(operation)).resolves.toBe(false);
  expect(putPaths).toHaveLength(3);
  expect([...new Set(putPaths)].map((path) => path.split('/').pop())).toEqual([
    'intent.json',
    'result.json',
  ]);
  expect([...objects.values()].map(String).join(' ')).not.toMatch(
    /PRIVATE_TEST_|synthetic-client-operation|synthetic-tenant/,
  );
});

test.each([0, 202])(
  'an ambiguous acknowledgment (%s) leaves intent evidence without granting dispatch',
  async (status) => {
    onPut = (path, body) => {
      objects.set(path, body);
      return status;
    };
    await expect(journal.claim(operation)).resolves.toBe(false);
    await journal.requireIntent(operation);
    await expect(
      journal.requireResult(operation, { ok: true }),
    ).rejects.toThrow();
  },
);

test.each([409, 412])(
  'status %s requires exact existing bytes',
  async (status) => {
    onPut = () => status;
    await expect(journal.claim(operation)).rejects.toThrow();
    onPut = (path, body) => {
      if (!objects.has(path)) {
        objects.set(path, body);
        return 200;
      }
      return status;
    };
    expect(await journal.claim(operation)).toBe(true);
    expect(await journal.claim(operation)).toBe(false);
    objects.set(putPaths[0], Buffer.from(JSON.stringify({ wrong: true })));
    await expect(journal.claim(operation)).rejects.toThrow();
  },
);

test('restore staleness and changed payloads collide with the original claim key', async () => {
  await journal.claim(operation);
  for (const stale of [
    { ...operation, id: randomUUID() },
    { ...operation, timeline_id: randomUUID(), generation: '2' },
    { ...operation, request_sha256: randomBytes(32).toString('hex') },
    { ...operation, plan: { nested: { z: 2 } } },
  ])
    await expect(journal.claim(stale)).rejects.toThrow();
  expect(new Set(putPaths).size).toBe(1);
  const differentOwner = {
    ...operation,
    owner_id: randomBytes(12).toString('hex'),
  };
  await expect(journal.claim(differentOwner)).resolves.toBe(true);
});

test('a result with a lost acknowledgment is confirmed by full content, never overwritten', async () => {
  await journal.claim(operation);
  onPut = (path, body) => {
    if (objects.has(path)) return 409;
    objects.set(path, body);
    return 0;
  };
  await journal.recordResult(operation, { ok: true });
  await journal.recordResult(operation, { ok: true });
  await expect(
    journal.recordResult(operation, { ok: false }),
  ).rejects.toThrow();
  await expect(
    journal.requireResult(operation, { ok: false }),
  ).rejects.toThrow();
  await journal.requireResult(operation, { ok: true });
});

test('orphan result, corrupt metadata, missing binding and journal outage block dispatch', async () => {
  await journal.claim(operation);
  await journal.recordResult(operation, { ok: true });
  const intent = putPaths[0];
  objects.delete(intent);
  await expect(journal.claim(operation)).rejects.toThrow();
  badMetadata = true;
  await expect(journal.claim(operation)).rejects.toThrow(
    'INVALID_EFFECT_JOURNAL_OBJECT',
  );
  getFailure = 503;
  await expect(journal.claim(operation)).rejects.toMatchObject({ status: 503 });
  getFailure = 0;
  objects.delete(marker);
  await expect(journal.claim(operation)).rejects.toThrow();
  expect(putPaths).toHaveLength(2);
});

test.each(['missing', 'changed'])(
  'a %s journal identity blocks evidence reads and result writes',
  async (state) => {
    const result = { ok: true };
    await journal.claim(operation);
    await journal.recordResult(operation, result);
    if (state === 'missing') objects.delete(marker);
    else objects.set(marker, Buffer.from('{"schema":1}'));

    await expect(journal.requireIntent(operation)).rejects.toThrow();
    await expect(journal.requireResult(operation, result)).rejects.toThrow();
    await expect(journal.recordResult(operation, result)).rejects.toThrow();
    expect(putPaths).toHaveLength(2);
  },
);

test.each([
  { EFFECT_JOURNAL_BUCKET: media.bucket },
  { EFFECT_JOURNAL_ACCESS_KEY: media.accessKey },
  { EFFECT_JOURNAL_SECRET_KEY: media.secretKey },
  { EFFECT_JOURNAL_REGION: 'us-east-1' },
  { EFFECT_JOURNAL_ENDPOINT: 'https://dev.r2.dev' },
  { EFFECT_JOURNAL_HMAC_KEY: env.EFFECT_JOURNAL_SECRET_KEY },
  { EFFECT_JOURNAL_HMAC_KEY: Buffer.alloc(32).toString('hex') },
])('journal configuration rejects an unsafe binding', (override) => {
  expect(() => r2EffectJournalConfig({ ...env, ...override }, media)).toThrow();
});
