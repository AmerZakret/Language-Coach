import { randomUUID } from 'node:crypto';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import {
  coordinationError,
  IsolatedCoordinationError,
} from './isolated-coordination-contract';
import {
  loadResumeMigration,
  verifySelectedCoordinationSchema,
  checkedCoordinationProfile,
  type CoordinationProfile,
} from './resume-migrations';
import {
  captureResumePlan,
  coordinationEventId,
  type ResumePlan,
  type RecoveryDecision,
} from './resume-contract';

/** Same-lineage, no-external-effects synthetic adapter. Each local connection is
 * released before contacting the other database. No callback supplies evidence. */
export class IsolatedResumeCoordinator {
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly application: ApplicationDatabase,
    confirmation?: 'synthetic-m4c-resume-tests',
    private readonly profile: CoordinationProfile = 'm4c-resume',
  ) {
    if (
      confirmation !== 'synthetic-m4c-resume-tests' ||
      !isIsolatedAuthority(
        authority,
        profile === 'wp1-runtime' || profile === 'wp2-runtime'
          ? profile
          : undefined,
        profile === 'wp1-runtime' || profile === 'wp2-runtime'
          ? 'timeline_operator'
          : undefined,
      ) ||
      application.config.role !== 'lc_app_operator'
    )
      throw new ApplicationPgError('DISABLED');
    checkedCoordinationProfile(profile);
  }
  private async app(sql: string, values: unknown[], write = false) {
    return this.application.withClient(async (client) => {
      let committing = false;
      try {
        await verifySelectedCoordinationSchema(
          client,
          'application',
          this.application.config,
          this.profile,
        );
        await client.query(
          write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        );
        await client.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('transaction_timeout','5s',true),set_config('synchronous_commit','on',true)",
        );
        const result = await client.query<{
          evidence: Record<string, unknown>;
        }>(sql, values);
        committing = write;
        const committed = await client.query('COMMIT');
        committing = false;
        if (committed.command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return result.rows[0].evidence;
      } catch (error) {
        const safe = coordinationError(error);
        if (
          committing &&
          (!safe.sqlState ||
            ['CONNECTION', 'TIMEOUT', 'DATABASE'].includes(safe.category))
        ) {
          this.application.discard(client);
          throw new IsolatedCoordinationError(
            'UNKNOWN_APPLICATION_COMMIT',
            'UNKNOWN_COMMIT',
          );
        }
        await client
          .query('ROLLBACK')
          .catch(() => this.application.discard(client));
        throw safe;
      }
    });
  }
  async plan() {
    const s = await this.authority.snapshot(),
      source = await this.authority.latestClose();
    if (s.mode !== 'CLOSED' || s.pending_intent_count !== '0')
      throw new IsolatedCoordinationError('ADOPTION_REQUIRED');
    const e = await this.app(
      'SELECT lc_app.m4c_closed_inventory($1::jsonb) AS evidence',
      [JSON.stringify(source)],
    );
    return captureResumePlan({
      ...source,
      kind: 'OPEN',
      intentId: randomUUID(),
      coordinatorId: randomUUID(),
      appEventId: randomUUID(),
      expectedRevision: s.revision,
      expectedControlVersion: e.controlVersion,
      sourceCloseIntentId: source.intentId,
      sourceCloseAppEventId: source.appEventId,
      inventorySha256: e.inventorySha256,
      applicationSchemaSha256: loadResumeMigration('application').digest,
      authoritySchemaSha256: loadResumeMigration('authority').digest,
      profile:
        this.profile === 'wp2-runtime'
          ? 'same-lineage-wp2-uploads-v1'
          : 'same-lineage-no-effects-v1',
    });
  }
  begin(input: ResumePlan) {
    return this.authority.resumeMutation(captureResumePlan(input), 'begin');
  }
  inspect(input: ResumePlan) {
    return this.authority.inspectResume(captureResumePlan(input));
  }
  private async current(plan: ResumePlan) {
    const intent = await this.inspect(plan);
    if (!intent) throw new IsolatedCoordinationError('RECOVERY_REQUIRED');
    const s = await this.authority.snapshot(),
      complete = intent.phase === 'COMPLETE';
    if (
      s.mode !== (complete ? 'OPEN' : 'CLOSED') ||
      s.timeline_id !== plan.dataTimelineId ||
      s.generation !== plan.generation ||
      s.revision !==
        (BigInt(intent.beginRevision) + (complete ? 1n : 0n)).toString() ||
      s.last_event !== coordinationEventId(plan.intentId, complete ? 4 : 1)
    )
      throw new IsolatedCoordinationError('COORDINATION_CONFLICT');
    return intent;
  }
  async apply(input: ResumePlan) {
    const plan = captureResumePlan(input);
    const i = await this.current(plan);
    if (i.phase === 'COMPLETE') return this.observe(plan);
    return this.app(
      'SELECT lc_app.m4c_apply_open($1::jsonb) AS evidence',
      [JSON.stringify(plan)],
      true,
    );
  }
  async observe(input: ResumePlan) {
    const plan = captureResumePlan(input),
      i = await this.current(plan);
    return this.app(
      'SELECT lc_app.m4c_observe_open($1::jsonb,$2::boolean) AS evidence',
      [JSON.stringify(plan), i.phase !== 'COMPLETE'],
    );
  }
  async record(input: ResumePlan, step: 2 | 3) {
    const plan = captureResumePlan(input),
      e = await this.observe(plan);
    return this.authority.resumeMutation(plan, 'record', step, e);
  }
  async complete(input: ResumePlan) {
    const plan = captureResumePlan(input);
    await this.observe(plan);
    return this.authority.resumeMutation(plan, 'complete');
  }
  async open(input: ResumePlan) {
    const plan = captureResumePlan(input);
    let i = await this.begin(plan);
    if (i.phase === 'PREPARED') {
      await this.apply(plan);
      i = await this.record(plan, 2);
    }
    if (i.phase === 'APP_COMMITTED') i = await this.record(plan, 3);
    if (i.phase === 'VERIFIED') i = await this.complete(plan);
    await this.observe(plan);
    await this.current(plan); // detect a superseding CLOSE after app observation
    return i;
  }
  async recover(input: ResumePlan): Promise<RecoveryDecision> {
    let plan: ResumePlan;
    try {
      plan = captureResumePlan(input);
    } catch {
      return { outcome: 'VERIFIED_REJECTED_ABORTED', reason: 'INVALID_INPUT' };
    }
    try {
      const i = await this.inspect(plan);
      if (!i)
        return {
          outcome: 'PENDING_RECOVERY',
          reason: 'NO_DURABLE_INTENT_OBSERVED',
          intentId: plan.intentId,
        };
      await this.current(plan);
      if (i.phase === 'PREPARED') {
        // The application may still be CLOSED or may have committed OPEN before
        // its response/authority step was lost. Both are resumable, never success.
        try {
          await this.observe(plan);
        } catch (error) {
          const safe = coordinationError(error);
          if (
            !(safe instanceof IsolatedCoordinationError) ||
            safe.code !== 'INCONSISTENT_EVIDENCE'
          )
            throw error;
          const source = await this.authority.sourceClose(plan);
          const closed = await this.app(
            'SELECT lc_app.m4c_closed_inventory($1::jsonb) AS evidence',
            [JSON.stringify(source)],
          );
          if (
            closed.inventorySha256 !== plan.inventorySha256 ||
            closed.applicationSchemaSha256 !== plan.applicationSchemaSha256
          )
            throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
        }
      } else await this.observe(plan);
      await this.current(plan);
      return {
        outcome:
          i.phase === 'COMPLETE' ? 'VERIFIED_COMMITTED' : 'PENDING_RECOVERY',
        reason:
          i.phase === 'COMPLETE'
            ? 'MATCHING_CURRENT_DURABLE_EVIDENCE'
            : 'MATCHING_INCOMPLETE_INTENT',
        intentId: plan.intentId,
        phase: i.phase,
      };
    } catch (error) {
      const safe = coordinationError(error),
        code =
          safe instanceof IsolatedCoordinationError ? safe.code : safe.category;
      return {
        outcome: [
          'COORDINATION_CONFLICT',
          'INCONSISTENT_EVIDENCE',
          'AUTHORITY_STATE_INVALID',
          'SCHEMA_MISMATCH',
        ].includes(code)
          ? 'INCONSISTENT_MANUAL_INTERVENTION'
          : 'PENDING_RECOVERY',
        reason: code,
        intentId: plan.intentId,
      };
    }
  }
}
