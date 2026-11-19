// TEST ONLY. Binds C2 synthetic upload evidence to real fenced PG references.
// Exclusion covers this cooperating protocol; no byte deletion capability exists.
import { Client } from 'pg';
import { JwtService } from '@nestjs/jwt';
import { ExtractJwt } from 'passport-jwt';
import { randomUUID } from 'node:crypto';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import {
  IsolatedWriteTransactions,
  type IsolatedWriteTx,
} from './isolated-write-transaction';
import {
  isolatedWriteRepositoryScope,
  repositoryQuery,
} from './repository-scope';
import {
  checkedIsolatedAuthorityConfig,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
import { verifySelectedCoordinationSchema } from './resume-migrations';
import type { CoordinationProfile } from './resume-migrations';
import { ApplicationPgError } from './pg-errors';
import { dataProperties } from './domain-row-mapping';
import { IDENTITY_V4 } from './pg-config';
import { sha256 } from './pg-schema';
import {
  SyntheticCommunityMedia,
  type SyntheticPreparedImage,
  type SyntheticImageEvidence,
} from './community-media';
import { PgCommunityRepository } from './community.repositories';
import {
  PgMutationReceiptsRepository,
  assertMutationReceipt,
  mutationRequestHash,
  mutationOperationId,
  type MutationTestAdmission,
} from './mutation-receipts.repository';
import {
  SyntheticUploadFiles,
  isSyntheticUploadFiles,
} from './guarded-upload.test-support';

export class ReferenceFailure extends ApplicationPgError {
  constructor(readonly code: string) {
    super('CHECK');
  }
}
const fail = (code: string): never => {
  throw new ReferenceFailure(code);
};
class BoundMedia extends SyntheticCommunityMedia {
  private readonly capabilities = new WeakMap<
    SyntheticPreparedImage,
    SyntheticImageEvidence & { owner: string; key: string; timeline: string }
  >();
  mint(
    owner: string,
    admission: MutationTestAdmission,
    evidence: SyntheticImageEvidence,
  ) {
    const cap = Object.freeze({}) as SyntheticPreparedImage;
    this.capabilities.set(
      cap,
      Object.freeze({
        ...evidence,
        owner,
        key: admission.operationId,
        timeline: admission.dataTimelineId,
      }),
    );
    return cap;
  }
  capture(
    cap: SyntheticPreparedImage,
    owner: string,
    admission: MutationTestAdmission,
  ) {
    const value = this.capabilities.get(cap);
    if (
      !value ||
      value.owner !== owner ||
      value.key !== admission.operationId ||
      value.timeline !== admission.dataTimelineId
    )
      return fail('CAPABILITY_BINDING');
    return Object.freeze({
      url: value.url,
      imageHash: value.imageHash,
      imageMime: value.imageMime,
      imageExtension: value.imageExtension,
    });
  }
  link(): undefined {
    return undefined; /* PG reference/receipt only, no storage mutation. */
  }
  assertSyntheticRemoval(url: string | null | undefined): undefined {
    if (url) return fail('IMAGE_REPLACEMENT_DISABLED');
    return undefined;
  }
}
export interface ReferenceObject {
  objectId: string;
  createEffect: string;
}
export interface AttachReference extends ReferenceObject {
  postId: string;
  expectedRevision: number;
  operationId: string;
}
export interface ExcludeReferences extends ReferenceObject {
  operationId: string;
}
export type ReferencePhase =
  | 'locked'
  | 'reference-written'
  | 'committed'
  | 'exclusion-permit'
  | 'database-excluded'
  | 'exclusion-committed'
  | 'excluded';
export class SyntheticMediaReferenceCoordinator {
  private readonly reader: IsolatedAuthority;
  private readonly transactions: IsolatedWriteTransactions;
  private readonly scope: ReturnType<typeof isolatedWriteRepositoryScope>;
  private readonly jwt: JwtService;
  private readonly pin: Readonly<{ timeline: string; generation: string }>;
  private readonly config: IsolatedAuthorityConfig;
  private readonly profile: CoordinationProfile;
  constructor(
    private readonly app: ApplicationDatabase,
    private readonly observer: IsolatedAuthority,
    config: IsolatedAuthorityConfig,
    private readonly files: SyntheticUploadFiles,
    key: string,
    pin: { timeline: string; generation: string },
    confirmation?:
      | 'synthetic-m6c-reference-only'
      | 'synthetic-m6e-sql-exclusion-only',
  ) {
    this.config = checkedIsolatedAuthorityConfig(config);
    if (
      ![
        'synthetic-m6c-reference-only',
        'synthetic-m6e-sql-exclusion-only',
      ].includes(confirmation ?? '') ||
      this.config.role !== 'timeline_reader' ||
      !isIsolatedAuthority(observer) ||
      !isSyntheticUploadFiles(files) ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      typeof key !== 'string' ||
      key.length < 48 ||
      key.length > 256 ||
      typeof pin.timeline !== 'string' ||
      !IDENTITY_V4.test(pin.timeline) ||
      pin.generation !== '1'
    )
      fail('DISABLED');
    this.pin = Object.freeze({ ...pin });
    this.profile =
      confirmation === 'synthetic-m6e-sql-exclusion-only' ? 'm6e-media' : 'm4b';
    this.reader = new IsolatedAuthority(this.config, 'synthetic-m4b-tests');
    this.transactions = new IsolatedWriteTransactions(
      app,
      this.reader,
      'synthetic-m4b-tests',
      this.profile,
    );
    this.scope = isolatedWriteRepositoryScope(
      this.transactions,
      'synthetic-m4b-tests',
    );
    this.jwt = new JwtService({ secret: key });
  }
  private capture<T extends ReferenceObject>(
    input: T,
    fields: readonly string[],
  ): T {
    dataProperties(input, fields);
    const q = Object.freeze({ ...input });
    if (
      typeof q.objectId !== 'string' ||
      !IDENTITY_V4.test(q.objectId) ||
      typeof q.createEffect !== 'string' ||
      !IDENTITY_V4.test(q.createEffect)
    )
      fail('OBJECT_ID');
    return q;
  }
  private async run<T>(
    bearer: string,
    work: (tx: IsolatedWriteTx, owner: string) => Promise<T>,
  ) {
    let owner: string;
    try {
      if (typeof bearer !== 'string' || bearer.length > 8192)
        return fail('AUTHENTICATION');
      const token = ExtractJwt.fromAuthHeaderAsBearerToken()({
        headers: { authorization: bearer },
      });
      if (!token) return fail('AUTHENTICATION');
      const p = await this.jwt.verifyAsync<{ sub: unknown }>(token, {
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
      if (typeof p.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(p.sub))
        return fail('AUTHENTICATION');
      owner = p.sub.toLowerCase();
    } catch {
      return fail('AUTHENTICATION');
    }
    const observed = await this.observer.checkpointObservation();
    if (
      observed.authorityDatabase !== this.config.database ||
      observed.timeline_id !== this.pin.timeline ||
      observed.generation !== this.pin.generation
    )
      fail('AUTHORITY_BINDING');
    const admission = await this.transactions.admit(owner);
    return this.transactions.run(admission, (tx) =>
      this.transactions.operation(tx, async () => {
        if (this.transactions.timeline(tx) !== this.pin.timeline)
          fail('TIMELINE');
        const actor = await repositoryQuery(
          this.scope,
          tx,
          'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
          [owner],
        );
        if (actor.rowCount !== 1) fail('AUTHENTICATION');
        return work(tx, owner);
      }),
    );
  }
  private async evidence(q: ReferenceObject, owner: string) {
    const s = await this.reader.snapshot(),
      l = await this.observer.mediaEvidence(q.objectId);
    const local = this.files.observe(q.objectId);
    if (
      !l ||
      l.id !== q.objectId ||
      l.create_effect !== q.createEffect ||
      l.owner_hash !== sha256(owner)
    )
      return fail('OBJECT_OWNER_OR_EFFECT');
    if (
      !l.create_valid ||
      l.create_status !== 'SETTLED' ||
      // This coordinator never dispatches deletion; any deletion effect needs
      // separate recovery, including superficially settled contradictory data.
      l.delete_effect !== null ||
      l.delete_status !== null ||
      l.timeline_id !== this.pin.timeline ||
      l.verified_timeline !== this.pin.timeline ||
      l.generation !== this.pin.generation ||
      l.verified_generation !== this.pin.generation ||
      l.environment !== s.environment ||
      l.namespace !== 'synthetic-m6b' ||
      l.bucket !== 'synthetic-fixture' ||
      l.storage_identity !== 'synthetic-m6b-files' ||
      l.public_name !== q.objectId + '.png' ||
      l.object_key !==
        `synthetic-m6b/${s.environment}/${this.pin.timeline}/${this.pin.generation}/${q.objectId}.png` ||
      l.content_type !== 'image/png' ||
      l.last_event !== l.status ||
      !l.events_sha256 ||
      local.state !== 'PRESENT' ||
      local.sha256 !== l.sha256 ||
      local.bytes !== l.bytes ||
      local.version !== l.version_id
    )
      return fail('EVIDENCE_UNKNOWN');
    return {
      ledger: l,
      url: '/uploads/community/' + l.public_name,
      snapshot: s,
    };
  }
  async attach(
    bearer: string,
    input: AttachReference,
    phase?: (phase: ReferencePhase) => Promise<void>,
  ) {
    const q = this.capture(input, [
      'objectId',
      'createEffect',
      'postId',
      'expectedRevision',
      'operationId',
    ]);
    if (
      typeof q.postId !== 'string' ||
      !/^[a-f0-9]{24}$/.test(q.postId) ||
      !Number.isSafeInteger(q.expectedRevision) ||
      q.expectedRevision < 0
    )
      fail('POST_INPUT');
    mutationOperationId(q.operationId);
    const result = await this.run(bearer, async (tx, owner) => {
      await phase?.('locked');
      const { ledger: l, url } = await this.evidence(q, owner);
      const admission = {
        operationId: q.operationId,
        dataTimelineId: this.pin.timeline,
        legacyReceipts: false,
      };
      const hash = mutationRequestHash({
        id: q.postId,
        text: undefined,
        removeImage: false,
        expectedRevision: q.expectedRevision,
        imageHash: l.sha256,
        imageMime: l.content_type,
        imageExtension: 'png',
      });
      const receipts = new PgMutationReceiptsRepository(this.scope, [
        'community-update',
      ]);
      const receipt = await receipts.findReceipt(
        tx,
        owner,
        'community-update',
        q.operationId,
      );
      if (receipt) {
        assertMutationReceipt(receipt, admission, hash);
        const frozen = receipt.result as Record<string, unknown> | null;
        if (!frozen || frozen.imageUrl !== url || frozen._id !== q.postId)
          fail('OBJECT_REPLAY_CONFLICT');
        return frozen;
      }
      if (
        !['STORED', 'LINKED'].includes(l.status) ||
        l.delete_operation !== null ||
        l.delete_effect !== null
      )
        fail('REFERENCE_EXCLUDED');
      const post = await repositoryQuery<{
        user_id: string;
        image_url: string | null;
      }>(
        this.scope,
        tx,
        'SELECT user_id,image_url FROM lc_app.community_posts WHERE id=$1 FOR UPDATE',
        [q.postId],
      );
      if (post.rowCount !== 1 || post.rows[0].user_id !== owner)
        fail('POST_OWNER');
      if (post.rows[0].image_url !== null) fail('IMAGE_REPLACEMENT_DISABLED');
      const media = new BoundMedia(),
        cap = media.mint(owner, admission, {
          url,
          imageHash: l.sha256,
          imageMime: l.content_type,
          imageExtension: 'png',
        });
      const repository = new PgCommunityRepository(
        this.scope,
        media,
        () => new Date(),
      );
      const frozen = await repository.mutate(
        tx,
        owner,
        {
          type: 'community-update',
          id: q.postId,
          expectedRevision: q.expectedRevision,
          image: cap,
        },
        admission,
      );
      await phase?.('reference-written');
      return frozen;
    });
    await phase?.('committed');
    return result;
  }
  async exclude(
    bearer: string,
    input: ExcludeReferences,
    phase?: (phase: ReferencePhase) => Promise<void>,
  ) {
    const q = this.capture(input, ['objectId', 'createEffect', 'operationId']);
    if (typeof q.operationId !== 'string' || !IDENTITY_V4.test(q.operationId))
      fail('OPERATION_ID');
    const result = await this.run(bearer, async (tx, owner) => {
      await phase?.('locked');
      const { ledger: l, url, snapshot: s } = await this.evidence(q, owner);
      const references = await repositoryQuery(
        this.scope,
        tx,
        `SELECT 1 FROM lc_app.community_posts WHERE image_url=$1
        UNION ALL SELECT 1 FROM lc_app.mutation_receipts
        WHERE jsonb_path_exists(result,'$.** ? (@ == $url)',jsonb_build_object('url',$1::text)) LIMIT 1`,
        [url],
      );
      if (references.rowCount) fail('REFERENCE_EXISTS');
      if (this.profile === 'm6e-media') {
        await repositoryQuery(
          this.scope,
          tx,
          'SELECT lc_app.m6e_exclude_media($1::jsonb)',
          [
            JSON.stringify({
              objectId: q.objectId,
              publicUrl: url,
              operationId: q.operationId,
              createEffect: q.createEffect,
              ownerId: owner,
              appStorageIdentity: this.app.config.identity!.storageIdentity,
              appDatabaseInstanceId:
                this.app.config.identity!.databaseInstanceId,
              timelineId: this.pin.timeline,
              generation: this.pin.generation,
              namespace: l.namespace,
              objectKey: l.object_key,
              version: l.version_id,
              sha256: l.sha256,
              bytes: l.bytes,
            }),
          ],
        );
        await phase?.('database-excluded');
      }
      if (l.status === 'DELETE_PENDING') {
        if (l.delete_operation !== q.operationId) fail('EXCLUSION_CONFLICT');
      } else {
        if (
          !['STORED', 'LINKED'].includes(l.status) ||
          l.delete_effect !== null
        )
          fail('EXCLUSION_CONFLICT');
        const client = new Client({
          connectionString: this.config.connectionString,
          connectionTimeoutMillis: 2000,
          statement_timeout: 5000,
          query_timeout: 5500,
          application_name: 'synthetic-m6c-reference',
        });
        client.on('error', () => undefined);
        try {
          await client.connect();
          await verifySelectedCoordinationSchema(
            client,
            'authority',
            this.config,
            'm4b',
          );
          const effect = randomUUID();
          await client.query(
            'SELECT timeline_authority.begin_file_effect($1,$2,$3,$4,$5,$6)',
            [
              s.environment,
              s.storage_identity,
              s.timeline_id,
              s.generation,
              effect,
              'upload-remove',
            ],
          );
          await phase?.('exclusion-permit');
          await client.query(
            "SELECT timeline_authority.object_record($1,$2,'DELETE_PENDING',NULL,$3,$4)",
            [q.objectId, effect, q.operationId, sha256(owner)],
          );
          await client.query(
            'SELECT timeline_authority.finish_file_effect($1)',
            [effect],
          );
          await phase?.('excluded');
        } finally {
          await client.end().catch(() => undefined);
        }
      }
      return Object.freeze({
        status:
          this.profile === 'm6e-media'
            ? 'DATABASE_REFERENCES_EXCLUDED'
            : 'COOPERATING_REFERENCES_EXCLUDED',
        objectId: q.objectId,
        operationId: q.operationId,
        deletionAuthorized: false,
        allWritersVerified: false,
        ...(this.profile === 'm6e-media'
          ? { guardDurable: true, deletionActuator: 'DISABLED' }
          : {}),
      });
    });
    await phase?.('exclusion-committed');
    return result;
  }
  async close() {
    await this.reader.close();
  }
}
