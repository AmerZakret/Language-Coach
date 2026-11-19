import { createServer, type Server } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  S3ObjectStorage,
  objectConfig,
  objectKey,
  storageIdentityBody,
} from './object-storage';

// A capture server has no buckets or objects. These requests can never modify a
// real store; assertions exercise the actual signing/transport refusal boundary.
const config = objectConfig({
  OBJECT_STORAGE_ENDPOINT: 'http://object-store:8333',
  OBJECT_STORAGE_BUCKET: 'language-coach-c2-local',
  OBJECT_STORAGE_NAMESPACE: 'community',
  OBJECT_STORAGE_IDENTITY: 'synthetic-control-write',
  OBJECT_STORAGE_ACCESS_KEY: randomBytes(32).toString('hex'),
  OBJECT_STORAGE_SECRET_KEY: randomBytes(32).toString('hex'),
  TIMELINE_AUTHORITY_ENVIRONMENT: 'synthetic',
  READINESS_TIMEOUT_MS: 1000,
});
const key = objectKey(
  config,
  '11111111-1111-4111-8111-111111111111',
  1,
  '22222222-2222-4222-8222-222222222222.png',
);
const bytes = Buffer.from('synthetic immutable bytes');
const headers = {
  'content-type': 'image/png',
  'x-amz-meta-sha256': createHash('sha256').update(bytes).digest('hex'),
  'if-none-match': '*',
  'cache-control': 'private, no-store',
  'content-disposition': 'inline',
};
const enabled =
  '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>';
let server: Server, storage: S3ObjectStorage, requests: string[];
beforeEach(async () => {
  requests = [];
  server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    req.resume();
    res.setHeader('x-amz-version-id', 'synthetic-version');
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  storage = new S3ObjectStorage({
    ...config,
    endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
type Attempt = [
  string,
  string,
  Record<string, string>,
  Buffer,
  Record<string, string>,
];
const attempts: Attempt[] = [
  [
    'lifecycle expiration',
    '',
    { lifecycle: '' },
    Buffer.from('<LifecycleConfiguration/>'),
    {},
  ],
  ['bucket tagging', '', { tagging: '' }, bytes, {}],
  ['bucket policy', '', { policy: '' }, bytes, {}],
  [
    'versioning suspension',
    '',
    { versioning: '' },
    Buffer.from(enabled.replace('Enabled', 'Suspended')),
    { 'content-type': 'application/xml' },
  ],
  [
    'versioning plus lifecycle',
    '',
    { versioning: '', lifecycle: '' },
    Buffer.from(enabled),
    { 'content-type': 'application/xml' },
  ],
  [
    'unconditional identity overwrite',
    'control/identity.json',
    {},
    Buffer.from(storageIdentityBody(config)),
    { 'content-type': 'application/json' },
  ],
  [
    'forged conditional identity',
    'control/identity.json',
    {},
    Buffer.from('{}'),
    { 'content-type': 'application/json', 'if-none-match': '*' },
  ],
  [
    'unconditional image overwrite',
    key,
    {},
    bytes,
    { ...headers, 'if-none-match': '' },
  ],
  [
    'cross-namespace conditional image',
    key.replace('community/', 'another/'),
    {},
    bytes,
    headers,
  ],
  [
    'copy-source image overwrite',
    key,
    {},
    bytes,
    { ...headers, 'x-amz-copy-source': '/other/key' },
  ],
  ['arbitrary control object', 'control/retention.json', {}, bytes, headers],
  ['object retention change', key, { retention: '' }, bytes, headers],
  [
    'inherited versioning cannot admit lifecycle',
    '',
    Object.assign(Object.create({ versioning: '' }) as Record<string, string>, {
      lifecycle: '',
    }),
    Buffer.from(enabled),
    { 'content-type': 'application/xml' },
  ],
  [
    'inherited conditions cannot admit copy-source headers',
    key,
    {},
    bytes,
    Object.assign(Object.create(headers) as Record<string, string>, {
      'x-amz-copy-source': '/other/key',
      a: '',
      b: '',
      c: '',
      d: '',
    }),
  ],
];
test.each(attempts)(
  '%s cannot obtain a PUT transport capability',
  async (_label, target, query, body, extra) => {
    await expect(
      storage.request('PUT', target, query, body, extra),
    ).rejects.toMatchObject({ response: { code: 'MEDIA_DELETION_DISABLED' } });
    expect(requests).toHaveLength(0);
  },
);
test('the existing non-destructive empty-bootstrap request shapes remain available', async () => {
  await storage.request('PUT');
  await storage.request('PUT', '', { versioning: '' }, Buffer.from(enabled), {
    'content-type': 'application/xml',
  });
  await storage.request(
    'PUT',
    'control/identity.json',
    {},
    Buffer.from(storageIdentityBody(config)),
    { 'content-type': 'application/json', 'if-none-match': '*' },
  );
  expect(requests).toHaveLength(3);
});
