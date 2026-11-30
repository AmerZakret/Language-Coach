import { createHmac } from 'node:crypto';
import {
  objectConfig,
  ObjectRequestError,
  R2JournalStorage,
  type ObjectConfig,
} from '../community/object-storage';
import { isTimelineId } from '../operations/timeline-contract';
import type { EffectOperation } from './effect-journal';
import { mapPayloadJson } from './pg-row-mapping';
import { ApplicationPgError } from './pg-errors';

export interface R2EffectJournalConfig {
  storage: Readonly<ObjectConfig>;
  media: Pick<
    ObjectConfig,
    'endpoint' | 'bucket' | 'namespace' | 'environment' | 'storageIdentity'
  >;
  hmacKey: string;
}

const sha256 = /^[a-f0-9]{64}$/;

export function r2EffectJournalConfig(
  env: Record<string, unknown>,
  media: Readonly<ObjectConfig>,
): R2EffectJournalConfig {
  if (env.EFFECT_JOURNAL_REGION !== 'auto')
    throw new Error('INVALID_EFFECT_JOURNAL_CONFIGURATION');
  const storage = objectConfig({
    OBJECT_STORAGE_REGION: env.EFFECT_JOURNAL_REGION,
    OBJECT_STORAGE_ENDPOINT: env.EFFECT_JOURNAL_ENDPOINT,
    OBJECT_STORAGE_BUCKET: env.EFFECT_JOURNAL_BUCKET,
    OBJECT_STORAGE_ACCESS_KEY: env.EFFECT_JOURNAL_ACCESS_KEY,
    OBJECT_STORAGE_SECRET_KEY: env.EFFECT_JOURNAL_SECRET_KEY,
    OBJECT_STORAGE_NAMESPACE: 'effect-journal',
    OBJECT_STORAGE_IDENTITY: 'effect-journal-v1',
    TIMELINE_AUTHORITY_ENVIRONMENT: media.environment,
    READINESS_TIMEOUT_MS: env.READINESS_TIMEOUT_MS,
  });
  const hmacKey = env.EFFECT_JOURNAL_HMAC_KEY;
  if (
    media.region !== 'auto' ||
    storage.bucket === media.bucket ||
    storage.accessKey === media.accessKey ||
    storage.secretKey === media.secretKey ||
    typeof hmacKey !== 'string' ||
    !sha256.test(hmacKey) ||
    new Set(hmacKey).size < 12 ||
    [
      media.accessKey,
      media.secretKey,
      storage.accessKey,
      storage.secretKey,
    ].some((credential) => credential.toLowerCase() === hmacKey)
  )
    throw new Error('INVALID_EFFECT_JOURNAL_CONFIGURATION');
  const { endpoint, bucket, environment, namespace, storageIdentity } = media;
  return {
    storage,
    media: { endpoint, bucket, environment, namespace, storageIdentity },
    hmacKey,
  };
}

// PostgreSQL JSONB can reorder keys. Encode JSON data canonically before hashing.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const data = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(data)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(data[key]))
      .join(',') +
    '}'
  );
}

function possibleWrite(error: unknown) {
  return (
    error instanceof ObjectRequestError &&
    (error.uncertain || error.status === 409 || error.status === 412)
  );
}

/**
 * External evidence only. Admission, live timeline fencing and result ownership
 * remain with the isolated authority and application repositories.
 */
export class R2EffectJournal {
  readonly #store: R2JournalStorage;
  readonly #key: Buffer;
  readonly #binding: string;

  constructor(config: R2EffectJournalConfig) {
    this.#store = new R2JournalStorage(config.storage);
    if (
      !sha256.test(config.hmacKey) ||
      config.storage.bucket === config.media.bucket ||
      config.storage.environment !== config.media.environment
    )
      throw new Error('INVALID_EFFECT_JOURNAL_CONFIGURATION');
    this.#key = Buffer.from(config.hmacKey, 'hex');
    this.#binding = this.mac('binding', [
      config.storage.endpoint,
      config.storage.bucket,
      config.storage.environment,
      config.media.endpoint,
      config.media.bucket,
      config.media.namespace,
      config.media.storageIdentity,
    ]);
  }

  identityRecord() {
    return Buffer.from(JSON.stringify({ schema: 1, binding: this.#binding }));
  }

  private mac(domain: string, value: unknown) {
    return createHmac('sha256', this.#key)
      .update(canonical([domain, value]))
      .digest('hex');
  }

  private describe(operation: EffectOperation) {
    const generation = Number(operation.generation);
    if (
      !isTimelineId(operation.id) ||
      !isTimelineId(operation.timeline_id) ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      String(generation) !== String(operation.generation) ||
      !/^[a-z][a-z0-9._-]{0,95}$/.test(operation.tenant) ||
      !/^[a-f0-9]{24}$/.test(operation.owner_id) ||
      !['upload', 'flashcard', 'chat', 'writing', 'pronunciation'].includes(
        operation.kind,
      ) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(operation.operation_id) ||
      !sha256.test(operation.request_sha256)
    )
      throw new ApplicationPgError('IDENTITY');
    // The key survives restoration of a snapshot from before the row existed.
    // Fresh row IDs, timeline and plan differences are checked as record content.
    const id = this.mac('operation', [
      this.#binding,
      operation.tenant,
      operation.owner_id,
      operation.kind,
      operation.operation_id,
    ]);
    const identity = this.mac('identity', [
      id,
      operation.id,
      operation.timeline_id,
      generation,
      operation.request_sha256,
      mapPayloadJson(operation.plan),
    ]);
    return { id, identity };
  }

  private record(id: string, identity: string, result?: string) {
    const kind = result === undefined ? 'intent' : 'result';
    return Buffer.from(
      JSON.stringify({
        schema: 1,
        kind,
        operation: id,
        identity,
        ...(result === undefined ? {} : { result }),
        mac: this.mac('record', [kind, id, identity, result ?? null]),
      }),
    );
  }

  private async read(key: string) {
    try {
      return await this.#store.read(key);
    } catch (error) {
      if (error instanceof ObjectRequestError && error.status === 404)
        return undefined;
      throw error;
    }
  }

  private async require(key: string, expected: Buffer) {
    const observed = await this.read(key);
    if (!observed) throw new ApplicationPgError('DISABLED');
    if (!observed.equals(expected)) throw new ApplicationPgError('IDENTITY');
  }

  private requireIdentity() {
    return this.require('identity.json', this.identityRecord());
  }

  /** A true return requires this PUT's own success acknowledgment. */
  async claim(operation: EffectOperation): Promise<boolean> {
    if (
      operation.state !== 'DISPATCHED' ||
      !isTimelineId(operation.dispatch_token)
    )
      throw new ApplicationPgError('IDENTITY');
    const { id, identity } = this.describe(operation);
    await this.requireIdentity();
    const existingResult = await this.read(id + '/result.json');
    if (existingResult) {
      let result: unknown;
      try {
        result = (JSON.parse(existingResult.toString()) as { result?: unknown })
          ?.result;
      } catch {
        throw new ApplicationPgError('IDENTITY');
      }
      if (
        typeof result !== 'string' ||
        !sha256.test(result) ||
        !existingResult.equals(this.record(id, identity, result))
      )
        throw new ApplicationPgError('IDENTITY');
      await this.require(id + '/intent.json', this.record(id, identity));
      return false;
    }
    const intent = this.record(id, identity);
    try {
      await this.#store.create(id + '/intent.json', intent);
      return true;
    } catch (error) {
      if (!possibleWrite(error)) throw error;
      await this.require(id + '/intent.json', intent);
      return false;
    }
  }

  async recordResult(operation: EffectOperation, outcome: unknown) {
    const { id, identity } = this.describe(operation);
    await this.requireIdentity();
    await this.require(id + '/intent.json', this.record(id, identity));
    const result = this.record(
      id,
      identity,
      this.mac('outcome', mapPayloadJson(outcome)),
    );
    try {
      await this.#store.create(id + '/result.json', result);
    } catch (error) {
      if (!possibleWrite(error)) throw error;
      await this.require(id + '/result.json', result);
    }
  }

  async requireResult(operation: EffectOperation, outcome: unknown) {
    const { id, identity } = this.describe(operation);
    await this.requireIdentity();
    await this.require(id + '/intent.json', this.record(id, identity));
    await this.require(
      id + '/result.json',
      this.record(id, identity, this.mac('outcome', mapPayloadJson(outcome))),
    );
  }

  async requireIntent(operation: EffectOperation) {
    const { id, identity } = this.describe(operation);
    await this.requireIdentity();
    await this.require(id + '/intent.json', this.record(id, identity));
  }
}
