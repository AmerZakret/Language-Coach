import { createHash, createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isTimelineId } from '../operations/timeline-contract';
import { denyMediaDeletion } from './media-deletion';

export const OBJECT_LIMIT = 5 * 1024 * 1024;
export interface ObjectInfo {
  size: number;
  contentType: string;
  sha256: string;
  version: string;
}
/** Exact-key operations only: no listing, public URLs, ACLs or control mutation. */
export interface ObjectStorage {
  createImmutable(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<ObjectInfo>;
  read(key: string, version: string): Promise<Buffer>;
  head(key: string, version: string): Promise<ObjectInfo>;
  delete(key: string): Promise<void>;
  checkAvailability(): Promise<void>;
  verifyIdentity(): Promise<void>;
}
export interface ObjectConfig {
  endpoint: string;
  bucket: string;
  namespace: string;
  environment: string;
  storageIdentity: string;
  accessKey: string;
  secretKey: string;
  timeout: number;
  region?: 'us-east-1' | 'auto';
}
const publicId = /^[a-z][a-z0-9-]{2,62}$/;
const encode = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
const hash = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');
const hmac = (key: Buffer | string, value: string) =>
  createHmac('sha256', key).update(value).digest();
export class ObjectRequestError extends Error {
  constructor(
    readonly uncertain = false,
    readonly status = 0,
  ) {
    super('OBJECT_STORAGE_UNAVAILABLE');
  }
}
export function objectConfig(env: Record<string, unknown>): ObjectConfig {
  const value = (name: string) =>
    typeof env[name] === 'string' ? String(env[name]) : '';
  const region = env.OBJECT_STORAGE_REGION ?? 'us-east-1';
  let url: URL;
  try {
    url = new URL(value('OBJECT_STORAGE_ENDPOINT'));
  } catch {
    throw new Error('INVALID_OBJECT_STORAGE_CONFIGURATION');
  }
  const r2 =
    /^[a-f0-9]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
      url.hostname,
    );
  const publicR2 = /(?:^|\.)r2\.dev\.?$/.test(url.hostname);
  const bucket = value('OBJECT_STORAGE_BUCKET'),
    namespace = value('OBJECT_STORAGE_NAMESPACE');
  const environment = value('TIMELINE_AUTHORITY_ENVIRONMENT'),
    storageIdentity = value('OBJECT_STORAGE_IDENTITY');
  const accessKey = value('OBJECT_STORAGE_ACCESS_KEY'),
    secretKey = value('OBJECT_STORAGE_SECRET_KEY');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' && url.hostname !== 'object-store') ||
    (region !== 'us-east-1' && region !== 'auto') ||
    publicR2 ||
    r2 !== (region === 'auto') ||
    (r2 && (url.protocol !== 'https:' || url.port)) ||
    !publicId.test(bucket) ||
    !publicId.test(namespace) ||
    !/^[a-z][a-z0-9._-]{0,63}$/.test(environment) ||
    !/^[a-z][a-z0-9._-]{0,95}$/.test(storageIdentity) ||
    !/^[A-Za-z0-9]{16,64}$/.test(accessKey) ||
    !/^[A-Za-z0-9+/=_-]{32,128}$/.test(secretKey) ||
    accessKey === secretKey
  )
    throw new Error('INVALID_OBJECT_STORAGE_CONFIGURATION');
  const timeout = Number(env.READINESS_TIMEOUT_MS ?? 5000);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 30000)
    throw new Error('INVALID_OBJECT_STORAGE_CONFIGURATION');
  return {
    endpoint: url.origin,
    bucket,
    namespace,
    environment,
    storageIdentity,
    accessKey,
    secretKey,
    timeout,
    ...(region === 'auto' ? { region } : {}),
  };
}
export function objectKey(
  c: ObjectConfig,
  timeline: string,
  generation: number,
  filename: string,
) {
  if (
    !isTimelineId(timeline) ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    !/^[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(filename) ||
    !isTimelineId(filename.split('.')[0])
  )
    throw new Error('INVALID_OBJECT_KEY');
  return `${c.namespace}/${c.environment}/${timeline}/${generation}/${filename}`;
}
export function storageIdentityBody(c: ObjectConfig) {
  return JSON.stringify({
    schema: c.region === 'auto' ? 2 : 1,
    bucket: c.bucket,
    namespace: c.namespace,
    environment: c.environment,
    storageIdentity: c.storageIdentity,
    versioning: c.region === 'auto' ? 'ConditionalETagAndSHA256' : 'Enabled',
  });
}
/** Small S3 REST subset, SigV4, one attempt, fixed endpoint, bounded responses. */
class S3Transport {
  private active = 0;
  constructor(private readonly config: Readonly<ObjectConfig>) {}
  async request(
    method: 'GET' | 'HEAD' | 'PUT',
    key = '',
    query: Record<string, string> = {},
    body: Buffer = Buffer.alloc(0),
    extra: Record<string, string> = {},
    maximum = OBJECT_LIMIT,
  ) {
    if (this.active >= 8) throw new ObjectRequestError();
    this.active++;
    try {
      const c = this.config,
        url = new URL(c.endpoint);
      const pathname =
        '/' +
        encode(c.bucket) +
        (key ? '/' + key.split('/').map(encode).join('/') : '');
      const search = Object.entries(query)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => encode(k) + '=' + encode(v))
        .join('&');
      const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''),
        day = date.slice(0, 8);
      const headers: Record<string, string> = {
        host: url.host,
        'x-amz-content-sha256': hash(body),
        'x-amz-date': date,
        ...extra,
      };
      const keys = Object.keys(headers).sort(),
        signed = keys.join(';');
      const canonical = [
        method,
        pathname,
        search,
        keys.map((k) => k + ':' + headers[k].trim() + '\n').join(''),
        signed,
        hash(body),
      ].join('\n');
      const region = c.region ?? 'us-east-1';
      const scope = `${day}/${region}/s3/aws4_request`;
      const signingKey = hmac(
        hmac(hmac(hmac('AWS4' + c.secretKey, day), region), 's3'),
        'aws4_request',
      );
      headers.authorization = [
        'AWS4-HMAC-SHA256 Credential=',
        c.accessKey,
        '/',
        scope,
        ', SignedHeaders=',
        signed,
        ', Signature=',
        hmac(
          signingKey,
          ['AWS4-HMAC-SHA256', date, scope, hash(canonical)].join('\n'),
        ).toString('hex'),
      ].join('');
      const mutating = method === 'PUT';
      return await new Promise<{
        body: Buffer;
        headers: import('node:http').IncomingHttpHeaders;
        status: number;
      }>((resolve, reject) => {
        let sent = false,
          done = false;
        const fail = () => {
          if (!done) {
            done = true;
            reject(new ObjectRequestError(mutating && sent));
          }
        };
        const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
          {
            hostname: url.hostname,
            port: url.port || undefined,
            method,
            path: pathname + (search ? '?' + search : ''),
            headers,
            maxHeaderSize: 16384,
          },
          (res) => {
            const buffers: Buffer[] = [];
            let size = 0;
            res.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > maximum) {
                res.destroy();
                req.destroy();
                fail();
              } else buffers.push(chunk);
            });
            res.on('error', fail);
            res.on('aborted', fail);
            res.on('end', () => {
              if (done) return;
              done = true;
              const status = res.statusCode || 0;
              if (status < 200 || status >= 300)
                reject(
                  new ObjectRequestError(mutating && status >= 500, status),
                );
              else
                resolve({
                  body: Buffer.concat(buffers),
                  headers: res.headers,
                  status,
                });
            });
          },
        );
        const timer = setTimeout(() => {
          req.destroy();
          fail();
        }, c.timeout);
        req.once('close', () => clearTimeout(timer));
        req.on('error', fail);
        req.on('finish', () => {
          sent = true;
        });
        req.end(body);
      });
    } finally {
      this.active--;
    }
  }
}

export class S3ObjectStorage implements ObjectStorage {
  readonly config: Readonly<ObjectConfig>;
  readonly #transport: S3Transport;

  constructor(config: ObjectConfig) {
    this.config = Object.freeze({ ...config });
    this.#transport = new S3Transport(this.config);
  }

  async request(
    method: string,
    key = '',
    query: Record<string, string> = {},
    body: Buffer = Buffer.alloc(0),
    extra: Record<string, string> = {},
    maximum = OBJECT_LIMIT,
  ) {
    // Also fence the public generic transport: delete(), bulk POST and alternate
    // verb casing must not bypass the disabled actuator. No network on refusal.
    if (
      (method !== 'GET' && method !== 'HEAD' && method !== 'PUT') ||
      Object.keys(query).some((name) => name.toLowerCase() === 'delete')
    )
      denyMediaDeletion();
    if (method === 'PUT') this.assertRetainingPut(key, query, body, extra);
    if (this.config.region === 'auto') {
      if (Object.keys(query).length || !key) denyMediaDeletion();
      if (key !== 'control/identity.json') this.key(key);
    }
    return this.#transport.request(method, key, query, body, extra, maximum);
  }

  private assertRetainingPut(
    key: string,
    query: Record<string, string>,
    body: Buffer,
    extra: Record<string, string>,
  ) {
    const queryNames = Object.keys(query);
    const exactHeaders = (expected: Record<string, string>) =>
      Object.keys(extra).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([name, value]) => Object.hasOwn(extra, name) && extra[name] === value,
      );
    // Preserve only the existing non-destructive empty-store bootstrap shapes.
    // In particular no lifecycle, policy, retention or Suspended-versioning PUT.
    if (!key) {
      if (!queryNames.length && !body.length && exactHeaders({})) return;
      if (
        queryNames.length === 1 &&
        queryNames[0] === 'versioning' &&
        query.versioning === '' &&
        body.toString() ===
          '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>' &&
        exactHeaders({ 'content-type': 'application/xml' })
      )
        return;
      denyMediaDeletion();
    }
    if (queryNames.length) denyMediaDeletion();
    if (key === 'control/identity.json') {
      if (
        body.toString() === storageIdentityBody(this.config) &&
        exactHeaders({
          'content-type': 'application/json',
          'if-none-match': '*',
        })
      )
        return;
      denyMediaDeletion();
    }
    try {
      this.key(key);
    } catch {
      denyMediaDeletion();
    }
    if (
      !body.length ||
      body.length > OBJECT_LIMIT ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(
        extra['content-type'],
      ) ||
      !exactHeaders({
        'content-type': extra['content-type'],
        'x-amz-meta-sha256': hash(body),
        'if-none-match': '*',
        'cache-control': 'private, no-store',
        'content-disposition': 'inline',
      })
    )
      denyMediaDeletion();
  }
  private key(key: string) {
    const prefix = `${this.config.namespace}/${this.config.environment}/`;
    if (
      !key.startsWith(prefix) ||
      !/^[a-zA-Z0-9/._-]{1,384}$/.test(key) ||
      key.includes('..') ||
      key.includes('//')
    )
      throw new Error('INVALID_OBJECT_KEY');
    const pieces = key.slice(prefix.length).split('/');
    if (
      pieces.length !== 3 ||
      !isTimelineId(pieces[0]) ||
      !/^[1-9][0-9]{0,15}$/.test(pieces[1]) ||
      !Number.isSafeInteger(Number(pieces[1])) ||
      !/^[a-f0-9-]{36}\.(jpg|png|webp)$/.test(pieces[2]) ||
      !isTimelineId(pieces[2].split('.')[0])
    )
      throw new Error('INVALID_OBJECT_KEY');
  }
  private version(version: string) {
    if (!/^[A-Za-z0-9._~-]{1,256}$/.test(version) || version === 'null')
      throw new Error('INVALID_OBJECT_VERSION');
  }
  private revision(
    headers: import('node:http').IncomingHttpHeaders,
    sha256: string,
  ) {
    if (this.config.region !== 'auto') {
      const version = String(headers['x-amz-version-id']);
      this.version(version);
      return version;
    }
    const etag = /^"([a-f0-9]{32})"$/.exec(String(headers.etag))?.[1];
    if (!etag || !/^[a-f0-9]{64}$/.test(sha256))
      throw new Error('INVALID_OBJECT_VERSION');
    return `r2-${etag}-${sha256}`;
  }

  private async readVersion(
    method: 'GET' | 'HEAD',
    key: string,
    version: string,
  ) {
    this.key(key);
    this.version(version);
    if (this.config.region === 'auto') {
      const revision = /^r2-([a-f0-9]{32})-[a-f0-9]{64}$/.exec(version);
      if (!revision) throw new Error('INVALID_OBJECT_VERSION');
      return this.request(method, key, {}, Buffer.alloc(0), {
        'if-match': `"${revision[1]}"`,
      });
    }
    return this.request(method, key, { versionId: version });
  }

  private info(headers: import('node:http').IncomingHttpHeaders): ObjectInfo {
    const size = Number(headers['content-length']),
      contentType = String(headers['content-type']),
      sha256 = String(headers['x-amz-meta-sha256']);
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > OBJECT_LIMIT ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(contentType) ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new Error('INVALID_OBJECT_METADATA');
    return {
      size,
      contentType,
      sha256,
      version: this.revision(headers, sha256),
    };
  }
  async createImmutable(key: string, body: Buffer, contentType: string) {
    this.key(key);
    if (
      !body.length ||
      body.length > OBJECT_LIMIT ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(contentType)
    )
      throw new Error('INVALID_OBJECT_METADATA');
    const sha256 = hash(body);
    const r = await this.request('PUT', key, {}, body, {
      'content-type': contentType,
      'x-amz-meta-sha256': sha256,
      'if-none-match': '*',
      'cache-control': 'private, no-store',
      'content-disposition': 'inline',
    });
    if (this.config.region === 'auto' && r.status !== 200)
      throw new ObjectRequestError(true, r.status);
    try {
      const version = this.revision(r.headers, sha256);
      return { size: body.length, contentType, sha256, version };
    } catch (error) {
      if (this.config.region === 'auto') throw new ObjectRequestError(true);
      throw error;
    }
  }
  async read(key: string, version: string) {
    const r = await this.readVersion('GET', key, version);
    const info = this.info(r.headers);
    if (
      info.version !== version ||
      r.body.length !== info.size ||
      hash(r.body) !== info.sha256
    )
      throw new Error('OBJECT_CHECKSUM_MISMATCH');
    return r.body;
  }
  async head(key: string, version: string) {
    const info = this.info(
      (await this.readVersion('HEAD', key, version)).headers,
    );
    if (info.version !== version) throw new Error('OBJECT_CHECKSUM_MISMATCH');
    return info;
  }
  /** Observe an exact immutable plan after an uncertain PUT, never list keys.
   * A precondition failure is observation, not permission to overwrite. */
  async recoverImmutable(key: string, body: Buffer, contentType: string) {
    this.key(key);
    let info: ObjectInfo;
    try {
      info = this.info((await this.request('HEAD', key)).headers);
    } catch (error) {
      if (!(error instanceof ObjectRequestError) || error.status !== 404)
        throw error;
      try {
        return await this.createImmutable(key, body, contentType);
      } catch (putError) {
        if (
          !(putError instanceof ObjectRequestError) ||
          !(
            putError.status === 412 ||
            (this.config.region === 'auto' && putError.status === 409)
          )
        )
          throw putError;
        info = this.info((await this.request('HEAD', key)).headers);
      }
    }
    return this.checkImmutable(key, body, contentType, info);
  }

  /** Positive observation of the exact media plan. Missing objects stay missing. */
  async observeImmutable(key: string, body: Buffer, contentType: string) {
    this.key(key);
    const info = this.info((await this.request('HEAD', key)).headers);
    return this.checkImmutable(key, body, contentType, info);
  }

  private async checkImmutable(
    key: string,
    body: Buffer,
    contentType: string,
    info: ObjectInfo,
  ) {
    if (
      info.size !== body.length ||
      info.contentType !== contentType ||
      info.sha256 !== hash(body) ||
      !(await this.read(key, info.version)).equals(body)
    )
      throw new Error('OBJECT_CHECKSUM_MISMATCH');
    return info;
  }
  delete(key: string): Promise<void> {
    return Promise.resolve().then(() => {
      this.key(key);
      denyMediaDeletion();
    });
  }
  async verifyIdentity() {
    const identity = await this.request(
      'GET',
      'control/identity.json',
      {},
      Buffer.alloc(0),
      {},
      2048,
    );
    if (identity.body.toString() !== storageIdentityBody(this.config))
      throw new Error('OBJECT_STORAGE_IDENTITY_MISMATCH');
    if (this.config.region === 'auto') return;
    const versioning = await this.request(
      'GET',
      '',
      { versioning: '' },
      Buffer.alloc(0),
      {},
      2048,
    );
    if (!/<Status>Enabled<\/Status>/.test(versioning.body.toString()))
      throw new Error('OBJECT_VERSIONING_REQUIRED');
  }
  checkAvailability() {
    return this.verifyIdentity();
  }
}

export const EFFECT_JOURNAL_PREFIX = 'effect-journal/v1/';
const JOURNAL_LIMIT = 2048;

/** Exact-key access to the separate journal bucket, with no control-plane API. */
export class R2JournalStorage {
  readonly #transport: S3Transport;
  readonly #prefix: string;

  constructor(config: Readonly<ObjectConfig>) {
    if (
      config.region !== 'auto' ||
      !/^[a-z][a-z0-9._-]{0,63}$/.test(config.environment)
    )
      throw new Error('INVALID_EFFECT_JOURNAL_CONFIGURATION');
    this.#transport = new S3Transport(Object.freeze({ ...config }));
    this.#prefix = EFFECT_JOURNAL_PREFIX + config.environment + '/';
  }

  private key(record: string) {
    if (
      !/^(?:identity\.json|[a-f0-9]{64}\/(?:intent|result)\.json)$/.test(record)
    )
      throw new Error('INVALID_EFFECT_JOURNAL_KEY');
    return this.#prefix + record;
  }

  async read(record: string) {
    const response = await this.#transport.request(
      'GET',
      this.key(record),
      {},
      Buffer.alloc(0),
      {},
      JOURNAL_LIMIT,
    );
    if (
      response.status !== 200 ||
      response.headers['content-type'] !== 'application/json' ||
      response.headers['x-amz-meta-sha256'] !== hash(response.body)
    )
      throw new Error('INVALID_EFFECT_JOURNAL_OBJECT');
    return response.body;
  }

  async create(record: string, body: Buffer) {
    if (!body.length || body.length > JOURNAL_LIMIT)
      throw new Error('INVALID_EFFECT_JOURNAL_OBJECT');
    const response = await this.#transport.request(
      'PUT',
      this.key(record),
      {},
      body,
      {
        'content-type': 'application/json',
        'x-amz-meta-sha256': hash(body),
        'cache-control': 'private, no-store',
        'if-none-match': '*',
      },
      JOURNAL_LIMIT,
    );
    if (response.status !== 200)
      throw new ObjectRequestError(true, response.status);
  }
}
