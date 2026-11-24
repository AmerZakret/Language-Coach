import { isDeepStrictEqual } from 'node:util';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import {
  verifySelectedCoordinationSchema,
  checkedCoordinationProfile,
  type CoordinationProfile,
} from './resume-migrations';
import { dataProperties, invalid } from './domain-row-mapping';
import { ApplicationPgError } from './pg-errors';
import { sha256 } from './pg-schema';
import { IDENTITY_V4 } from './pg-config';
import type { SyntheticVersionObservation } from './media-recovery-contract';

/** Read-only reconciliation assessment. No storage adapter/callback, delete,
 * dispatch, retry, permit release or adoption method. No Nest/provider wiring. */
export class IsolatedMediaRecovery {
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly app: ApplicationDatabase,
    confirmation?: 'synthetic-m4g-media-tests',
    private readonly profile: CoordinationProfile = 'm4b',
  ) {
    if (
      confirmation !== 'synthetic-m4g-media-tests' ||
      !isIsolatedAuthority(authority) ||
      app.config.role !== 'lc_app_runtime'
    )
      throw new ApplicationPgError('DISABLED');
    checkedCoordinationProfile(profile);
  }
  async inspect(id: string, input: SyntheticVersionObservation) {
    dataProperties(input, [
      'scope',
      'objectId',
      'storageIdentity',
      'key',
      'version',
      'sha256',
      'bytes',
      'contentType',
      'state',
    ]);
    const o = Object.freeze({ ...input });
    if (
      typeof id !== 'string' ||
      !IDENTITY_V4.test(id) ||
      o.objectId !== id ||
      o.scope !== 'synthetic-version-only' ||
      !['PRESENT', 'ABSENT', 'UNKNOWN'].includes(o.state) ||
      typeof o.storageIdentity !== 'string' ||
      typeof o.key !== 'string' ||
      (o.version !== null &&
        (typeof o.version !== 'string' ||
          !o.version.length ||
          o.version.length > 256)) ||
      (o.sha256 !== null &&
        (typeof o.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(o.sha256))) ||
      (o.bytes !== null &&
        (!Number.isSafeInteger(o.bytes) || o.bytes < 1 || o.bytes > 5242880)) ||
      (o.contentType !== null &&
        !['image/png', 'image/jpeg', 'image/webp'].includes(o.contentType))
    )
      return invalid();
    const before = await this.authority.snapshot(),
      ledger = await this.authority.mediaEvidence(id);
    const result = (
      status: 'PENDING' | 'UNKNOWN' | 'COMPLETE' | 'INCONSISTENT',
      reason: string,
      references: number | null = null,
    ) =>
      Object.freeze({
        objectId: id,
        status,
        reason,
        references,
        referenceDomains: Object.freeze([
          'lc_app.community_posts',
          'lc_app.mutation_receipts',
        ]),
        referenceScope: 'BOUNDED_PG_SNAPSHOT_ONLY' as const,
        allReferenceDomainsVerified: false as const,
        referenceExclusionVerified: false as const,
        deletionEligibility: 'DENY' as const,
        deletionActuator: 'DISABLED' as const,
        createEffectId: ledger?.create_effect ?? null,
        deleteEffectId: ledger?.delete_effect ?? null,
        deleteOperationId: ledger?.delete_operation ?? null,
        evidenceSha256: ledger?.events_sha256 ?? null,
        storageScope: 'SYNTHETIC_VERSION_ONLY' as const,
        deletionAuthorized: false as const,
        authorityCompletionAuthorized: false as const,
      });
    if (!ledger) return result('PENDING', 'MISSING_DURABLE_OBJECT');
    if (
      before.application_storage_identity !==
        this.app.config.identity?.storageIdentity ||
      before.application_database_instance_id !==
        this.app.config.identity?.databaseInstanceId
    )
      return result('INCONSISTENT', 'APPLICATION_STORE_CONFLICT');
    const url = '/uploads/community/' + ledger.public_name;
    const references = await this.app.withClient(async (c) => {
      await verifySelectedCoordinationSchema(
        c,
        'application',
        this.app.config,
        this.profile,
      );
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        await c.query("SET LOCAL transaction_timeout='5s'");
        const binding = await c.query<{ matches: boolean }>(
          `SELECT (c.data_timeline_id=$1 AND b.data_timeline_id=$1 AND b.authority_generation::text=$2 AND b.authority_environment=$3 AND b.authority_storage_identity=$4) AS matches FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b`,
          [
            before.timeline_id,
            before.generation,
            before.environment,
            before.storage_identity,
          ],
        );
        if (binding.rowCount !== 1 || !binding.rows[0].matches)
          throw new ApplicationPgError('IDENTITY');
        const r = await c.query<{
          user_id: string;
          domain: 'post' | 'receipt';
        }>(
          `SELECT user_id,'post' AS domain FROM lc_app.community_posts WHERE image_url=$1
           UNION ALL SELECT user_id,'receipt' AS domain FROM lc_app.mutation_receipts
           WHERE jsonb_path_exists(result,'$.** ? (@ == $url)',jsonb_build_object('url',$1::text))
           LIMIT 10001`,
          [url],
        );
        if (r.rows.length > 10000)
          throw new ApplicationPgError('SCHEMA_MISMATCH');
        await c.query('COMMIT');
        return r.rows;
      } catch (error) {
        await c.query('ROLLBACK').catch(() => this.app.discard(c));
        throw error;
      }
    });
    const fresh = await this.authority.mediaEvidence(id),
      after = await this.authority.snapshot();
    if (!isDeepStrictEqual(before, after) || !isDeepStrictEqual(ledger, fresh))
      return result('UNKNOWN', 'EVIDENCE_CHANGED', references.length);
    const n = references.length;
    if (
      ledger.verified_timeline !== after.timeline_id ||
      ledger.verified_generation !== after.generation ||
      !ledger.create_valid ||
      (ledger.delete_effect !== null && !ledger.delete_valid) ||
      !ledger.events_sha256 ||
      (ledger.last_event !== ledger.status &&
        !(
          ledger.status === 'DELETE_PENDING' &&
          ledger.last_event === 'DELETE_DISPATCHED'
        )) ||
      references.some(
        (r) => r.domain === 'post' && sha256(r.user_id) !== ledger.owner_hash,
      )
    )
      return result('INCONSISTENT', 'IDENTITY_OR_JOURNAL_CONFLICT', n);
    if (
      o.storageIdentity !== ledger.storage_identity ||
      o.key !== ledger.object_key ||
      ledger.object_key !==
        `${ledger.namespace}/${ledger.environment}/${ledger.timeline_id}/${ledger.generation}/${ledger.public_name}`
    )
      return result('INCONSISTENT', 'STORAGE_IDENTITY_CONFLICT', n);
    if (ledger.create_status === 'ACTIVE' || ledger.delete_status === 'ACTIVE')
      return result('UNKNOWN', 'ACTIVE_OR_ORPHAN_EFFECT', n);
    if (
      ledger.create_status !== 'SETTLED' ||
      (ledger.delete_status !== null && ledger.delete_status !== 'SETTLED')
    )
      return result('UNKNOWN', 'ISOLATED_EFFECT_REQUIRES_REVIEW', n);
    if (n && ledger.status === 'DELETED')
      return result('INCONSISTENT', 'DELETED_OBJECT_STILL_REFERENCED', n);
    if (o.state !== 'PRESENT')
      return result(
        o.state === 'ABSENT' && n ? 'INCONSISTENT' : 'UNKNOWN',
        'VERSION_NOT_VERIFIED',
        n,
      );
    if (
      !ledger.version_id ||
      o.version !== ledger.version_id ||
      o.sha256 !== ledger.sha256 ||
      o.bytes !== ledger.bytes ||
      o.contentType !== ledger.content_type
    )
      return result('INCONSISTENT', 'VERSION_CONTENT_CONFLICT', n);
    if (ledger.status === 'LINKED' && n > 0)
      return result('COMPLETE', 'REFERENCED_VERSION_RETAINED', n);
    if (
      ledger.status === 'DELETED' &&
      n === 0 &&
      ledger.delete_operation &&
      ledger.delete_effect &&
      ledger.delete_valid
    )
      return result('UNKNOWN', 'CROSS_STORE_REFERENCE_EXCLUSION_UNVERIFIED', n);
    return result(
      'PENDING',
      n
        ? 'REFERENCE_PROTECTED_LINK_RECORD_REQUIRED'
        : 'NO_DELETION_OR_COMPLETION_PROOF',
      n,
    );
  }
}
