import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import {
  S3ObjectStorage,
  objectConfig,
  objectKey,
  storageIdentityBody,
} from './object-storage';
import { validateEnvironment } from '../config/runtime-config';
import { assertNewEmptyObjectStore } from '../tooling/object-bootstrap-cli';

const env = {
  OBJECT_STORAGE_ENDPOINT: 'http://object-store:8333',
  OBJECT_STORAGE_BUCKET: 'language-coach-c2-local',
  OBJECT_STORAGE_NAMESPACE: 'community',
  OBJECT_STORAGE_IDENTITY: 'synthetic-object-data',
  OBJECT_STORAGE_ACCESS_KEY: randomBytes(32).toString('hex'),
  OBJECT_STORAGE_SECRET_KEY: randomBytes(32).toString('hex'),
  TIMELINE_AUTHORITY_ENVIRONMENT: 'synthetic',
  READINESS_TIMEOUT_MS: 100,
};
const c = objectConfig(env),
  A = '11111111-1111-4111-8111-111111111111',
  name = '22222222-2222-4222-8222-222222222222.png',
  key = objectKey(c, A, 1, name),
  bytes = Buffer.from('synthetic bounded adapter bytes');
const sha = createHash('sha256').update(bytes).digest('hex');
let server: Server,
  adapter: S3ObjectStorage,
  mode: string,
  r2: boolean,
  conflict: 'missing' | 'competing-put' | undefined,
  requests: {
    method: string;
    url: string;
    headers: import('node:http').IncomingHttpHeaders;
  }[];
beforeEach(async () => {
  mode = 'ok';
  r2 = false;
  conflict = undefined;
  requests = [];
  server = createServer((req, res) => {
    requests.push({ method: req.method!, url: req.url!, headers: req.headers });
    if (mode === 'hang') return;
    if (mode === 'denied') {
      res.writeHead(403).end();
      return;
    }
    if (mode === 'lost') {
      req.socket.destroy();
      return;
    }
    if (mode === 'redirect') {
      res
        .writeHead(307, { location: 'http://127.0.0.1:1/credential-leak' })
        .end();
      return;
    }
    if (req.url?.includes('versioning')) {
      res.end(
        '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>',
      );
      return;
    }
    if (req.url?.includes('control/identity.json')) {
      res.end(
        mode === 'wrong-identity' ? '{}' : storageIdentityBody(adapter.config),
      );
      return;
    }
    if (r2) {
      if (conflict === 'missing' && req.method === 'HEAD') {
        conflict = 'competing-put';
        res.writeHead(404).end();
        return;
      }
      if (conflict === 'competing-put' && req.method === 'PUT') {
        conflict = undefined;
        req.resume();
        res.writeHead(409).end();
        return;
      }
      if (mode === 'missing') {
        res.writeHead(404).end();
        return;
      }
      const etag = '"' + createHash('md5').update(bytes).digest('hex') + '"';
      res.setHeader('ETag', etag);
      if (req.headers['if-match'] && req.headers['if-match'] !== etag) {
        res.writeHead(412).end();
        return;
      }
    } else res.setHeader('x-amz-version-id', 'synthetic-version');
    if (req.method === 'PUT' || req.method === 'DELETE') {
      req.resume();
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('x-amz-meta-sha256', sha);
    res.end(
      req.method === 'HEAD'
        ? undefined
        : mode === 'corrupt'
          ? Buffer.alloc(bytes.length)
          : bytes,
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  adapter = new S3ObjectStorage({
    ...c,
    endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
test('immutable create uses conditional write, bounded digest and signed exact request', async () => {
  expect(await adapter.createImmutable(key, bytes, 'image/png')).toMatchObject({
    version: 'synthetic-version',
    sha256: sha,
  });
  expect(requests).toHaveLength(1);
  expect(requests[0].headers['if-none-match']).toBe('*');
  expect(requests[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
  expect(requests[0].headers['x-amz-meta-sha256']).toBe(sha);
});
test('read/head bind retained version and checksum; deletion remains disabled', async () => {
  expect(await adapter.read(key, 'synthetic-version')).toEqual(bytes);
  expect((await adapter.head(key, 'synthetic-version')).sha256).toBe(sha);
  await expect(adapter.delete(key)).rejects.toMatchObject({
    response: { code: 'MEDIA_DELETION_DISABLED' },
  });
  expect(requests[0].url).toContain('?versionId=synthetic-version');
  expect(requests).toHaveLength(2);
});
test.each(['DELETE', 'delete', 'Delete', 'POST', 'post', 'PATCH'])(
  'generic transport cannot bypass deletion denial with %s',
  async (method) => {
    await expect(
      adapter.request(method, key, { delete: '' }),
    ).rejects.toMatchObject({ response: { code: 'MEDIA_DELETION_DISABLED' } });
    expect(requests).toHaveLength(0);
  },
);
test('delete markers, explicit versions, and bulk-delete query cannot obtain transport authority', async () => {
  await expect(adapter.delete(key)).rejects.toMatchObject({
    response: { code: 'MEDIA_DELETION_DISABLED' },
  });
  await expect(
    adapter.request('DELETE', key, { versionId: 'synthetic-version' }),
  ).rejects.toThrow();
  await expect(adapter.request('PUT', key, { delete: '' })).rejects.toThrow();
  expect(requests).toHaveLength(0);
});
test.each(['wrong-identity', 'denied', 'redirect', 'hang'])(
  'availability fails closed on %s without retry/fallback',
  async (m) => {
    mode = m;
    await expect(adapter.checkAvailability()).rejects.toThrow();
    expect(requests).toHaveLength(1);
  },
);
test('lost upload acknowledgement is explicitly uncertain', async () => {
  mode = 'lost';
  await expect(
    adapter.createImmutable(key, bytes, 'image/png'),
  ).rejects.toMatchObject({ uncertain: true });
  expect(requests).toHaveLength(1);
});
test('corrupt stored bytes fail checksum verification', async () => {
  mode = 'corrupt';
  await expect(adapter.read(key, 'synthetic-version')).rejects.toThrow(
    'OBJECT_CHECKSUM_MISMATCH',
  );
});
test.each([
  '../other',
  'community/synthetic/../../secret',
  key.replace('/synthetic/', '/other/'),
  key.replace(A, 'invalid'),
  key.replace(name, 'untrusted-name.png'),
])('forged/path-traversal key refuses network: %s', async (k) => {
  await expect(adapter.delete(k)).rejects.toThrow('INVALID_OBJECT_KEY');
  expect(requests).toHaveLength(0);
});
test.each(['null', '../secret', 'x'.repeat(257), ''])(
  'invalid object version refuses network',
  async (v) => {
    await expect(adapter.read(key, v)).rejects.toThrow(
      'INVALID_OBJECT_VERSION',
    );
    expect(requests).toHaveLength(0);
  },
);
test('size/type limits reject before transport', async () => {
  await expect(
    adapter.createImmutable(key, Buffer.alloc(5242881), 'image/png'),
  ).rejects.toThrow();
  await expect(
    adapter.createImmutable(key, bytes, 'text/html'),
  ).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

test('R2 signs for auto and binds private reads to ETag and verified SHA-256', async () => {
  r2 = true;
  adapter = new S3ObjectStorage({ ...adapter.config, region: 'auto' });
  await adapter.verifyIdentity();
  const info = await adapter.createImmutable(key, bytes, 'image/png');
  expect(info.version).toMatch(/^r2-[a-f0-9]{32}-[a-f0-9]{64}$/);
  await expect(adapter.head(key, info.version)).resolves.toEqual(info);
  await expect(adapter.read(key, info.version)).resolves.toEqual(bytes);
  expect(requests.map(({ method }) => method)).toEqual([
    'GET',
    'PUT',
    'HEAD',
    'GET',
  ]);
  expect(
    requests.every(({ headers }) =>
      headers.authorization?.includes('/auto/s3/aws4_request'),
    ),
  ).toBe(true);
  expect(requests[1].headers).toMatchObject({
    'if-none-match': '*',
    'cache-control': 'private, no-store',
  });
  expect(requests[2].headers['if-match']).toBe(
    '"' + info.version.split('-')[1] + '"',
  );
  expect(requests[3].url).not.toContain('?');
  const wrongDigest = info.version.slice(0, -64) + '0'.repeat(64);
  await expect(adapter.head(key, wrongDigest)).rejects.toThrow(
    'OBJECT_CHECKSUM_MISMATCH',
  );
  mode = 'corrupt';
  await expect(adapter.read(key, info.version)).rejects.toThrow(
    'OBJECT_CHECKSUM_MISMATCH',
  );
  mode = 'missing';
  await expect(
    adapter.observeImmutable(key, bytes, 'image/png'),
  ).rejects.toMatchObject({
    status: 404,
  });
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(1);
  await expect(
    adapter.request('PUT', '', { versioning: '' }),
  ).rejects.toThrow();
  await expect(adapter.request('DELETE', key)).rejects.toThrow();
});

test('R2 media checks actual bytes after a concurrent 409', async () => {
  r2 = true;
  adapter = new S3ObjectStorage({ ...adapter.config, region: 'auto' });
  conflict = 'missing';
  await expect(
    adapter.recoverImmutable(key, bytes, 'image/png'),
  ).resolves.toMatchObject({ sha256: sha });
  mode = 'corrupt';
  conflict = 'missing';
  await expect(
    adapter.recoverImmutable(key, bytes, 'image/png'),
  ).rejects.toThrow('OBJECT_CHECKSUM_MISMATCH');
});

test('R2 accepts the private account API hostname only with auto region', () => {
  const endpoint = 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com';
  expect(
    objectConfig({
      ...env,
      OBJECT_STORAGE_ENDPOINT: endpoint,
      OBJECT_STORAGE_REGION: 'auto',
    }).region,
  ).toBe('auto');
  expect(() =>
    objectConfig({ ...env, OBJECT_STORAGE_ENDPOINT: endpoint }),
  ).toThrow();
  expect(() =>
    objectConfig({
      ...env,
      OBJECT_STORAGE_ENDPOINT: 'https://development.r2.dev',
      OBJECT_STORAGE_REGION: 'auto',
    }),
  ).toThrow();
});
test.each([
  { OBJECT_STORAGE_ENDPOINT: 'http://external.example' },
  { OBJECT_STORAGE_ENDPOINT: 'https://name:password@store.example' },
  { OBJECT_STORAGE_ENDPOINT: 'https://development.r2.dev' },
  { OBJECT_STORAGE_NAMESPACE: '../other' },
  { OBJECT_STORAGE_ACCESS_KEY: '' },
  { OBJECT_STORAGE_SECRET_KEY: '' },
])(
  'configuration rejects insecure endpoint or absent identity/credentials',
  (change) => {
    expect(() => objectConfig({ ...env, ...change })).toThrow();
  },
);
test.each([
  ['FILESYSTEM', {}, 'UPLOAD_STORAGE_BACKEND'],
  [
    'S3',
    {
      ...env,
      OBJECT_STORAGE_ENDPOINT:
        'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com',
      OBJECT_STORAGE_REGION: 'auto',
      UPLOAD_MIGRATION_STATE: 'NEW_EMPTY',
    },
    'R2 uploads require a verified recovery fence',
  ],
])(
  'required staging profile rejects unsafe upload configuration for %s',
  (backend, storage, error) => {
    expect(() =>
      validateEnvironment({
        ...storage,
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://db.example.invalid/test',
        JWT_SECRET: randomBytes(32).toString('hex'),
        AI_ENABLED: 'false',
        PRONUNCIATION_ENABLED: 'false',
        DATA_TIMELINE_ID: A,
        DEPLOYMENT_PROFILE: 'DURABLE_REQUIRED',
        TIMELINE_AUTHORITY_MODE: 'DURABLE_REQUIRED',
        TIMELINE_AUTHORITY_ENVIRONMENT: 'synthetic',
        TIMELINE_AUTHORITY_STORAGE_ID: 'synthetic-authority',
        TIMELINE_AUTHORITY_GENERATION: 1,
        TIMELINE_AUTHORITY_URL: [
          'postgresql://',
          'reader',
          ':',
          randomBytes(32).toString('hex'),
          '@authority/test',
        ].join(''),
        UPLOAD_STORAGE_BACKEND: backend,
      }),
    ).toThrow(error);
  },
);

test.each([
  '<Version><Key>community/old/object.png</Key></Version>',
  '<DeleteMarker><Key>community/old/object.png</Key></DeleteMarker>',
  '<Version><Key>control/identity.json</Key></Version><Version><Key>control/identity.json</Key></Version>',
])(
  'new-empty bootstrap rejects retained object history without a write',
  async (history) => {
    const request = jest.spyOn(adapter, 'request').mockResolvedValue({
      status: 200,
      headers: {},
      body: Buffer.from(
        '<ListVersionsResult><IsTruncated>false</IsTruncated>' +
          history +
          '</ListVersionsResult>',
      ),
    });
    await expect(assertNewEmptyObjectStore(adapter)).rejects.toThrow(
      'NEW_EMPTY_OBJECT_STORE_REQUIRED',
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('GET');
    expect(request.mock.calls[0][2]).toEqual({ versions: '', 'max-keys': '2' });
  },
);

test.each([
  '<ListVersionsResult><IsTruncated>true</IsTruncated></ListVersionsResult>',
  '<Error/>',
])(
  'new-empty bootstrap rejects truncated or unrecognized inventory',
  async (xml) => {
    jest
      .spyOn(adapter, 'request')
      .mockResolvedValue({ status: 200, headers: {}, body: Buffer.from(xml) });
    await expect(assertNewEmptyObjectStore(adapter)).rejects.toThrow(
      'NEW_EMPTY_OBJECT_STORE_REQUIRED',
    );
  },
);
