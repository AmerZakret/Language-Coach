// Explicit disposable PG/S3 bridge. Never imported by the active Mongo module.
import { createHash, randomUUID } from 'node:crypto';
import { NotFoundException, ConflictException } from '@nestjs/common';
import { maxLength } from 'class-validator';
import { CommunityImageStorage } from '../community/community-image.storage';
import { denyMediaDeletion } from '../community/media-deletion';
import {
  objectConfig,
  objectKey,
  S3ObjectStorage,
  type ObjectConfig,
} from '../community/object-storage';
import { EffectJournal, type EffectOperation } from './effect-journal';
import { ApplicationPgError } from './pg-errors';
import { PgCommunityRepository } from './community.repositories';
import {
  repositoryQuery,
  isolatedReadRepositoryScope,
} from './repository-scope';
import { ApplicationDatabase } from './application-database';
import { withVerifiedReadSnapshot } from './read-snapshot-broker';
import { isDeepStrictEqual } from 'node:util';
import type {
  CommunityMediaPort,
  PreparedCommunityImage,
  SyntheticImageEvidence,
} from './community-media';
import {
  mutationOperationId,
  mutationRequestHash,
  type MutationTestAdmission,
} from './mutation-receipts.repository';
import { decodePayloadText } from './pg-row-mapping';
import { tryTargetLanguage } from '../common/target-language';
import { BadRequestException } from '@nestjs/common';
import { dataProperties } from './domain-row-mapping';
import { IDENTITY_V4 } from './pg-config';

export interface StoredImage {
  id: string;
  tenant: string;
  owner_id: string;
  public_url: string;
  object_key: string;
  version: string;
  sha256: string;
  bytes: number;
  content_type: string;
  timeline_id: string;
  generation: string;
}
const digest = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');
const urlPattern =
  /^\/uploads\/community\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(png|jpg|webp)$/;
const mediaInstances = new WeakSet<object>();
export function isEffectsMedia(
  value: unknown,
  journal: EffectJournal,
): value is EffectsMedia {
  return (
    typeof value === 'object' &&
    value !== null &&
    mediaInstances.has(value) &&
    (value as EffectsMedia).journal === journal
  );
}
/** All object keys and versions come from the durable plan, never an HTTP field.
 * Retention references do not grant reads. No removal/cleanup actuator exists.
 */
export class EffectsMedia implements CommunityMediaPort {
  readonly config: Readonly<ObjectConfig>;
  private readonly store: S3ObjectStorage;
  private readonly normalizer = new CommunityImageStorage();
  private readonly capabilities = new WeakMap<
    PreparedCommunityImage,
    {
      owner: string;
      key: string;
      timeline: string;
      image: SyntheticImageEvidence;
    }
  >();
  private readonly captured = new WeakSet<SyntheticImageEvidence>();
  constructor(
    readonly journal: EffectJournal,
    input: ObjectConfig,
    confirmation: 'isolated-wp2-only',
  ) {
    const c = objectConfig({
      OBJECT_STORAGE_ENDPOINT: input.endpoint,
      OBJECT_STORAGE_REGION: input.region,
      OBJECT_STORAGE_BUCKET: input.bucket,
      OBJECT_STORAGE_NAMESPACE: input.namespace,
      TIMELINE_AUTHORITY_ENVIRONMENT: input.environment,
      OBJECT_STORAGE_IDENTITY: input.storageIdentity,
      OBJECT_STORAGE_ACCESS_KEY: input.accessKey,
      OBJECT_STORAGE_SECRET_KEY: input.secretKey,
      READINESS_TIMEOUT_MS: input.timeout,
    });
    if (
      confirmation !== 'isolated-wp2-only' ||
      Object.getPrototypeOf(journal) !== EffectJournal.prototype ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      process.env.NODE_ENV === 'production' ||
      c.endpoint !== 'http://object-store:8333' ||
      !c.bucket.startsWith('language-coach-wp2-') ||
      !c.namespace.startsWith('wp2-') ||
      c.environment !== 'synthetic-m4b'
    )
      throw new ApplicationPgError('DISABLED');
    this.config = Object.freeze(c);
    this.store = new S3ObjectStorage(this.config);
    mediaInstances.add(this);
  }
  async checkAvailability() {
    await this.store.checkAvailability();
    await this.store.verifyIdentity();
  }
  async verifyConfiguration(metadata: ApplicationDatabase) {
    const j = this.journal,
      c = this.config,
      before = await j.authority.snapshot();
    await j.authority.assertObjectBinding({
      environment: c.environment,
      namespace: c.namespace,
      bucket: c.bucket,
      storageIdentity: c.storageIdentity,
    });
    const r = isolatedReadRepositoryScope(
      j.database,
      'wp2-runtime',
      'synthetic-m6c-read-only',
    );
    await withVerifiedReadSnapshot(
      metadata,
      j.database,
      before,
      'wp2-runtime',
      (snapshotId, deadline) =>
        r.transactions.run(
          async (tx) => {
            const result = await repositoryQuery<{
                namespace: string;
                environment: string;
                bucket: string;
                storage_identity: string;
              }>(r.scope, tx, 'SELECT * FROM lc_app.wp2_storage_binding'),
              b = result.rows[0];
            if (
              result.rowCount !== 1 ||
              b.namespace !== c.namespace ||
              b.environment !== c.environment ||
              b.bucket !== c.bucket ||
              b.storage_identity !== c.storageIdentity
            )
              throw new ApplicationPgError('IDENTITY');
          },
          {
            isolation: 'REPEATABLE READ',
            readOnly: true,
            snapshotId,
            timeoutMs: Math.max(1, deadline - Date.now()),
          },
        ),
    );
    if (!isDeepStrictEqual(before, await j.authority.snapshot()))
      throw new ApplicationPgError('IDENTITY');
  }
  private async binding(bearer: string) {
    return this.journal.transact(bearer, async (tx) => {
      const r = await repositoryQuery<{
        namespace: string;
        environment: string;
        bucket: string;
        storage_identity: string;
      }>(this.journal.scope, tx, 'SELECT * FROM lc_app.wp2_storage_binding');
      const b = r.rows[0],
        c = this.config;
      if (
        r.rowCount !== 1 ||
        b.namespace !== c.namespace ||
        b.environment !== c.environment ||
        b.bucket !== c.bucket ||
        b.storage_identity !== c.storageIdentity
      )
        throw new ApplicationPgError('IDENTITY');
    });
  }
  async createPost(
    bearer: string,
    key: string,
    learningLanguage: string,
    text: string | undefined,
    file: Express.Multer.File,
  ) {
    const language = tryTargetLanguage(learningLanguage);
    mutationOperationId(key);
    if (
      !language ||
      (text !== undefined &&
        (typeof text !== 'string' || !maxLength(text, 1000)))
    )
      throw new BadRequestException();
    const image = await this.normalizer.normalize(file),
      hash = digest(image.buffer),
      mime =
        image.extension === 'jpg' ? 'image/jpeg' : 'image/' + image.extension;
    const state = await this.journal.authority.snapshot(),
      id = randomUUID();
    const input = {
      learningLanguage: language,
      text: text ?? null,
      imageHash: hash,
      imageMime: mime,
      imageExtension: image.extension,
    };
    const observed = await this.journal.observe(bearer, 'upload', key, input);
    if (!observed || observed.state === 'PREPARED') await this.binding(bearer);
    // Reject a text-only receipt with this key before irreversible object I/O.
    const incompatible =
      observed && observed.state !== 'PREPARED'
        ? false
        : await this.journal.transact(bearer, async (tx, owner) => {
            const r = await repositoryQuery<{ bad: boolean }>(
              this.journal.scope,
              tx,
              `SELECT EXISTS(SELECT 1 FROM lc_app.mutation_receipts r WHERE r.user_id=$1 AND r.operation_type='community-create' AND r.operation_id=$2 AND NOT EXISTS(SELECT 1 FROM lc_app.wp2_effect_operations e WHERE e.owner_id=$1 AND e.kind='upload' AND e.operation_id=$2 AND e.state='COMPLETE')) bad`,
              [owner, key],
            );
            return r.rows[0].bad;
          });
    if (incompatible) throw new ConflictException('Effect operation conflict');
    let operation =
      observed ??
      (await this.journal.prepare(bearer, 'upload', key, input, {
        ...input,
        id,
        publicName: id + '.' + image.extension,
        objectKey: objectKey(
          this.config,
          state.timeline_id,
          Number(state.generation),
          id + '.' + image.extension,
        ),
      }));
    const persist = async (info: {
      version: string;
      sha256: string;
      size: number;
      contentType: string;
    }) => {
      if (
        info.sha256 !== hash ||
        info.size !== image.buffer.length ||
        info.contentType !== mime
      )
        throw new ApplicationPgError('IDENTITY');
      const plan = operation.plan;
      operation = await this.journal.transact(bearer, async (tx, owner) => {
        const values = [
          plan.id,
          operation.tenant,
          owner,
          '/uploads/community/' + String(plan.publicName),
          plan.objectKey,
          info.version,
          info.sha256,
          info.size,
          info.contentType,
          operation.timeline_id,
          operation.generation,
        ];
        if (operation.state !== 'RESULT' && operation.state !== 'COMPLETE')
          await repositoryQuery(
            this.journal.scope,
            tx,
            'INSERT INTO lc_app.wp2_objects(id,tenant,owner_id,public_url,object_key,version,sha256,bytes,content_type,timeline_id,generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING',
            values,
          );
        const match = await repositoryQuery(
          this.journal.scope,
          tx,
          'SELECT 1 FROM lc_app.wp2_objects WHERE id=$1 AND tenant=$2 AND owner_id=$3 AND public_url=$4 AND object_key=$5 AND version=$6 AND sha256=$7 AND bytes=$8 AND content_type=$9 AND timeline_id=$10 AND generation=$11',
          values,
        );
        if (match.rowCount !== 1) throw new ApplicationPgError('IDENTITY');
        if (operation.state === 'RESULT' || operation.state === 'COMPLETE') {
          const result = operation.result as { url?: string; version?: string };
          if (result?.url !== values[3] || result.version !== info.version)
            throw new ApplicationPgError('IDENTITY');
          return operation;
        }
        return this.journal.record(tx, owner, operation, 'RESULT', {
          url: values[3],
          version: info.version,
        });
      });
    };
    if (operation.state !== 'PREPARED') {
      const resumed = await this.journal.authority.resumeEffect<{
        version: string;
        sha256: string;
        size: number;
        contentType: string;
      }>(
        {
          operationId: operation.id,
          ownerHash: digest(operation.owner_id),
          requestHash: operation.request_sha256,
          model: 'upload-store',
        },
        async () => {
          operation = await this.journal.recoverClaim(bearer, operation);
        },
        async (known) => {
          const evidence = this.journal.externalEvidence;
          if (evidence) {
            if (known) {
              await evidence.requireResult(operation, known);
            } else {
              // Recover the exact immutable bytes. Absence or uncertainty keeps
              // the operation pending and never permits a new PUT.
              await evidence.requireIntent(operation);
              const info = await this.store.observeImmutable(
                String(operation.plan.objectKey),
                image.buffer,
                mime,
              );
              await evidence.recordResult(operation, info);
              return info;
            }
          }
          if (known && operation.state !== 'COMPLETE') {
            // A durable historical PUT receipt is not proof that its exact
            // version is readable now. Do not publish a new post during an
            // outage or silently choose a newer object version.
            const key = String(operation.plan.objectKey),
              info = await this.store.head(key, known.version);
            if (
              info.version !== known.version ||
              info.sha256 !== known.sha256 ||
              info.size !== known.size ||
              info.contentType !== known.contentType ||
              !(await this.store.read(key, known.version)).equals(image.buffer)
            )
              throw new ApplicationPgError('IDENTITY');
          }
          return (
            known ??
            this.store.recoverImmutable(
              String(operation.plan.objectKey),
              image.buffer,
              mime,
            )
          );
        },
        persist,
      );
      if (!resumed) {
        if (this.journal.externalEvidence) return this.journal.pending();
        if (operation.state === 'RESULT' || operation.state === 'COMPLETE')
          throw new ApplicationPgError('IDENTITY');
        operation = await this.journal.recoverClaim(bearer, operation);
      }
    }
    if (operation.state === 'PREPARED' || operation.state === 'DISPATCHED') {
      if (operation.state === 'PREPARED') {
        const claim = await this.journal.claim(bearer, operation.id);
        if (!claim.claimed) return this.journal.pending();
        operation = claim.operation;
      }
      const plan = operation.plan,
        c = this.config;
      await this.journal.authority.createObjectEffect(
        {
          operationId: operation.id,
          requestHash: operation.request_sha256,
          id: String(plan.id),
          publicName: String(plan.publicName),
          key: String(plan.objectKey),
          environment: c.environment,
          namespace: c.namespace,
          bucket: c.bucket,
          storageIdentity: c.storageIdentity,
          ownerHash: digest(operation.owner_id),
          sha256: hash,
          bytes: image.buffer.length,
          contentType: mime,
        },
        async () => {
          await this.journal.claimExternalDispatch(operation);
          const key = String(plan.objectKey);
          const info = await this.store.createImmutable(
            key,
            image.buffer,
            mime,
          );
          const evidence = this.journal.externalEvidence;
          if (evidence) {
            const observed = await this.store.observeImmutable(
              key,
              image.buffer,
              mime,
            );
            if (!isDeepStrictEqual(observed, info))
              throw new ApplicationPgError('IDENTITY');
            await evidence.recordResult(operation, info);
          }
          return info;
        },
        persist,
      );
    }
    if (operation.state !== 'RESULT' && operation.state !== 'COMPLETE')
      return this.journal.pending();
    return this.completePost(bearer, operation);
  }
  private async completePost(bearer: string, operation: EffectOperation) {
    return this.journal.transact(bearer, async (tx, owner) => {
      await repositoryQuery(
        this.journal.scope,
        tx,
        'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
        [owner],
      );
      const current = await repositoryQuery<{ state: string }>(
        this.journal.scope,
        tx,
        'SELECT state FROM lc_app.wp2_effect_operations WHERE id=$1 AND owner_id=$2',
        [operation.id, owner],
      );
      if (
        !current.rows[0] ||
        !['RESULT', 'COMPLETE'].includes(current.rows[0].state)
      )
        throw new ApplicationPgError('IDENTITY');
      if (current.rows[0].state === 'COMPLETE') {
        const receipt = await repositoryQuery(
          this.journal.scope,
          tx,
          "SELECT 1 FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type='community-create' AND operation_id=$2",
          [owner, operation.operation_id],
        );
        if (receipt.rowCount !== 1) throw new ApplicationPgError('IDENTITY');
      }
      const plan = operation.plan,
        cap = Object.freeze({}) as PreparedCommunityImage;
      dataProperties(plan, [
        'learningLanguage',
        'text',
        'imageHash',
        'imageMime',
        'imageExtension',
        'id',
        'publicName',
        'objectKey',
      ]);
      if (
        operation.kind !== 'upload' ||
        typeof plan.id !== 'string' ||
        !IDENTITY_V4.test(plan.id) ||
        typeof plan.imageHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(plan.imageHash) ||
        !['png', 'jpg', 'webp'].includes(String(plan.imageExtension)) ||
        plan.publicName !== plan.id + '.' + String(plan.imageExtension) ||
        plan.imageMime !==
          (plan.imageExtension === 'jpg'
            ? 'image/jpeg'
            : 'image/' + String(plan.imageExtension)) ||
        typeof plan.learningLanguage !== 'string' ||
        tryTargetLanguage(plan.learningLanguage) !== plan.learningLanguage ||
        (plan.text !== null && typeof plan.text !== 'string') ||
        plan.objectKey !==
          objectKey(
            this.config,
            operation.timeline_id,
            Number(operation.generation),
            String(plan.publicName),
          )
      )
        throw new ApplicationPgError('CHECK');
      const admission = {
        operationId: operation.operation_id,
        dataTimelineId: operation.timeline_id,
      };
      const image = Object.freeze({
        url: '/uploads/community/' + String(plan.publicName),
        imageHash: String(plan.imageHash),
        imageMime: String(plan.imageMime),
        imageExtension: String(plan.imageExtension) as 'png' | 'jpg' | 'webp',
      });
      this.capabilities.set(cap, {
        owner,
        key: admission.operationId,
        timeline: admission.dataTimelineId,
        image,
      });
      const users = await repositoryQuery<{ name: string | null }>(
        this.journal.scope,
        tx,
        'SELECT name FROM lc_app.users WHERE id=$1',
        [owner],
      );
      const repo = new PgCommunityRepository(
        this.journal.scope,
        this,
        () => new Date(),
      );
      try {
        const result = await repo.mutate(
          tx,
          owner,
          {
            type: 'community-create',
            authorName:
              users.rows[0].name === null
                ? 'User'
                : decodePayloadText(users.rows[0].name),
            learningLanguage: String(plan.learningLanguage),
            ...(plan.text === null ? {} : { text: plan.text }),
            image: cap,
          },
          admission,
        );
        if (operation.state !== 'COMPLETE')
          await this.journal.record(tx, owner, operation, 'COMPLETE');
        return result;
      } finally {
        this.capabilities.delete(cap);
      }
    });
  }
  capture(
    cap: PreparedCommunityImage,
    owner: string,
    admission: MutationTestAdmission,
  ) {
    const c = this.capabilities.get(cap);
    if (
      !c ||
      c.owner !== owner ||
      c.key !== admission.operationId ||
      c.timeline !== admission.dataTimelineId
    )
      throw new ApplicationPgError('DISABLED');
    this.captured.add(c.image);
    return c.image;
  }
  link(image: SyntheticImageEvidence) {
    if (!this.captured.has(image)) throw new ApplicationPgError('DISABLED');
  }
  assertSyntheticRemoval(url: string | null | undefined) {
    if (url) denyMediaDeletion();
  }
  async read(bearer: string, url: string) {
    if (typeof url !== 'string' || !urlPattern.test(url))
      throw new NotFoundException();
    await this.binding(bearer);
    const observe = () =>
      this.journal.transact(bearer, async (tx) => {
        const r = await repositoryQuery<StoredImage>(
          this.journal.scope,
          tx,
          `SELECT o.* FROM lc_app.wp2_objects o WHERE public_url=$1 AND tenant=$2 AND NOT EXISTS(SELECT 1 FROM lc_app.wp2_exclusions x WHERE x.object_id=o.id) AND EXISTS(SELECT 1 FROM lc_app.community_posts p WHERE p.image_url=o.public_url)`,
          [url, this.journal.database.config.identity!.storageIdentity],
        );
        return r.rows[0] ?? null;
      });
    const o = await observe();
    if (!o) throw new NotFoundException();
    const buffer = await this.verifyStored(o);
    // Fresh visibility and generation checks after I/O prevent stale cached grants.
    if (JSON.stringify(await observe()) !== JSON.stringify(o))
      throw new NotFoundException();
    return { buffer, contentType: o.content_type };
  }
  private async verifyStored(o: StoredImage) {
    const url = o.public_url;
    if (!urlPattern.test(url)) throw new ApplicationPgError('IDENTITY');
    if (
      o.object_key !==
      objectKey(
        this.config,
        o.timeline_id,
        Number(o.generation),
        url.slice('/uploads/community/'.length),
      )
    )
      throw new ApplicationPgError('IDENTITY');
    const ledger = await this.journal.authority.objectObservation(
      url.slice('/uploads/community/'.length),
    );
    if (
      !ledger ||
      !['STORED', 'LINKED'].includes(String(ledger.status)) ||
      ledger.object_key !== o.object_key ||
      ledger.version_id !== o.version ||
      ledger.sha256 !== o.sha256 ||
      ledger.owner_hash !== digest(o.owner_id) ||
      ledger.environment !== this.config.environment ||
      ledger.namespace !== this.config.namespace ||
      ledger.bucket !== this.config.bucket ||
      ledger.storage_identity !== this.config.storageIdentity ||
      ledger.timeline_id !== o.timeline_id ||
      String(ledger.generation) !== String(o.generation) ||
      ledger.verified_timeline !== o.timeline_id ||
      String(ledger.verified_generation) !== String(o.generation)
    )
      throw new ApplicationPgError('IDENTITY');
    const buffer = await this.store.read(o.object_key, o.version);
    if (buffer.length !== o.bytes || digest(buffer) !== o.sha256)
      throw new ApplicationPgError('IDENTITY');
    return buffer;
  }
  /** Durable registered-PG exclusion followed by fresh, exact storage evidence.
   * A crash/outage retains the permanent guard; a retry observes the same object.
   * This is not all-store reference authority and never grants unlink/delete.
   */
  async prepareExclusion(bearer: string, id: string, key: string) {
    if (typeof id !== 'string' || !IDENTITY_V4.test(id))
      throw new NotFoundException();
    mutationOperationId(key);
    const observe = () =>
      this.journal.transact(bearer, async (tx, owner) => {
        const result = await repositoryQuery<StoredImage>(
          this.journal.scope,
          tx,
          'SELECT * FROM lc_app.wp2_objects WHERE id=$1 AND owner_id=$2 AND tenant=$3',
          [id, owner, this.journal.database.config.identity!.storageIdentity],
        );
        if (result.rowCount !== 1) throw new NotFoundException();
        return result.rows[0];
      });
    const object = await observe();
    await this.binding(bearer);
    const requestHash = mutationRequestHash({
      scope: 'registered-pg-reference-exclusion',
      object,
      namespace: this.config.namespace,
      bucket: this.config.bucket,
      storageIdentity: this.config.storageIdentity,
    });
    // No SQL lock spans object-store I/O. The immutable tombstone, not a held
    // connection or a process-local flag, excludes all enrolled reference writes.
    const guard = await this.exclude(bearer, id, key, requestHash);
    await this.store.verifyIdentity();
    const head = await this.store.head(object.object_key, object.version);
    if (
      head.version !== object.version ||
      head.sha256 !== object.sha256 ||
      head.size !== object.bytes ||
      head.contentType !== object.content_type
    )
      throw new ApplicationPgError('IDENTITY');
    await this.verifyStored(object);
    if (!isDeepStrictEqual(object, await observe()))
      throw new ApplicationPgError('IDENTITY');
    // Re-observe the exact durable guard through fresh generation admission.
    const retained = await this.exclude(bearer, id, key, requestHash);
    if (!isDeepStrictEqual(guard, retained))
      throw new ApplicationPgError('IDENTITY');
    return Object.freeze({
      scope: 'REGISTERED_POSTGRESQL_SOURCES_ONLY' as const,
      guard,
      object: Object.freeze({ ...object }),
      operationId: key,
      requestSha256: requestHash,
      storageIdentity: this.config.storageIdentity,
      namespace: this.config.namespace,
      bucket: this.config.bucket,
      allWritersVerified: false as const,
      physicalDeletionAuthorized: false as const,
      unlinkAuthorized: false as const,
      deletionActuator: 'DISABLED' as const,
    });
  }
  async exclude(bearer: string, id: string, key: string, requestHash: string) {
    return this.journal.transact(
      bearer,
      async (tx, owner) =>
        (
          await repositoryQuery<{ value: unknown }>(
            this.journal.scope,
            tx,
            'SELECT lc_app.wp2_exclude($1,$2,$3,$4) value',
            [id, owner, key, requestHash],
          )
        ).rows[0].value,
    );
  }
}
