import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { verifyResumeSchema, loadResumeMigration } from './resume-migrations';
import {
  IsolatedCoordinationError,
  coordinationError,
} from './isolated-coordination-contract';
/** Assessment-only provenance. No allocate, install, rebind, import or OPEN API. */
export class IsolatedImportAssessment {
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly application: ApplicationDatabase,
    confirmation?: 'synthetic-m4d-recovery-tests',
  ) {
    if (
      confirmation !== 'synthetic-m4d-recovery-tests' ||
      !isIsolatedAuthority(authority) ||
      application.config.role !== 'lc_app_operator'
    )
      throw new ApplicationPgError('DISABLED');
  }
  async inspect(assessmentId: string) {
    const before = await this.authority.snapshot();
    if (before.mode !== 'CLOSED' || before.pending_intent_count !== '0')
      throw new IsolatedCoordinationError('ADOPTION_REQUIRED');
    const control = await this.application.withClient(async (client) => {
      await verifyResumeSchema(client, 'application', this.application.config);
      const r = await client.query<{
        last_intent_id: string;
        authority_generation: string;
      }>(
        'SELECT c.last_intent_id,b.authority_generation FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b',
      );
      if (r.rowCount !== 1)
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      return r.rows[0];
    });
    const source = (
      await this.authority.recoveryRead(control.last_intent_id)
    )[0];
    if (!source || source.plan.kind !== 'CLOSE')
      throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
    const e = await this.application.withClient(async (client) => {
      await verifyResumeSchema(client, 'application', this.application.config);
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const r = await client.query<{ evidence: Record<string, string> }>(
          'SELECT lc_app.m4c_closed_inventory($1::jsonb) AS evidence',
          [JSON.stringify(source.plan)],
        );
        await client.query('COMMIT');
        return r.rows[0].evidence;
      } catch (error) {
        await client
          .query('ROLLBACK')
          .catch(() => this.application.discard(client));
        throw coordinationError(error);
      }
    });
    const after = await this.authority.snapshot();
    if (
      before.revision !== after.revision ||
      before.generation !== after.generation ||
      before.last_event !== after.last_event
    )
      throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
    const evidence = {
      status: 'BLOCKED_VALIDATION_ONLY',
      adoptionAuthorized: false as const,
      authorityGeneration: after.generation,
      authorityRevision: after.revision,
      authorityTimelineId: after.timeline_id,
      appStorageIdentity: e.storageIdentity,
      appDatabaseInstanceId: e.databaseInstanceId,
      appGeneration: control.authority_generation,
      appTimelineId: e.dataTimelineId,
      controlVersion: e.controlVersion,
      inventorySha256: e.inventorySha256,
      schemaSha256: loadResumeMigration('application').digest,
    };
    await this.authority.recordImportAssessment(assessmentId, evidence);
    return Object.freeze({
      assessmentId,
      evidence: Object.freeze(evidence),
      blockers: Object.freeze([
        'INDEPENDENT_HIGH_WATER_REQUIRED',
        'EXTERNAL_ISOLATION_REQUIRED',
        'SEAL_INSTALL_IMPORT_RECONCILE_NOT_IMPLEMENTED',
        'PHYSICAL_RESTORE_NOT_VALIDATED',
        'EXTERNAL_MEDIA_PROOF_REQUIRED',
      ]),
    });
  }
}
