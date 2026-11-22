import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import {
  checkedCoordinationProfile,
  usesResumeCoordination,
  verifySelectedCoordinationSchema,
  type CoordinationProfile,
} from './resume-migrations';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { coordinationEventId, type RecoveryDecision } from './resume-contract';
import {
  captureClosePlan,
  coordinationError,
  IsolatedCoordinationError,
  type ClosePlan,
} from './isolated-coordination-contract';

/** Each authority call commits/releases its local connection before app work.
 * No legacy AuthorityOperator.exclusive, held authority lease, callback or H→A. */
export class IsolatedCloseCoordinator {
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly application: ApplicationDatabase,
    confirmation?: 'synthetic-m4b-tests',
    private readonly profile: CoordinationProfile = 'm4b',
  ) {
    if (
      confirmation !== 'synthetic-m4b-tests' ||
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
  begin(input: ClosePlan) {
    return this.authority.begin(captureClosePlan(input));
  }
  inspect(input: ClosePlan) {
    return this.authority.inspect(captureClosePlan(input));
  }
  async apply(input: ClosePlan) {
    const plan = captureClosePlan(input);
    const persisted = await this.authority.inspect(plan);
    if (!persisted) throw new IsolatedCoordinationError('RECOVERY_REQUIRED');
    const snapshot = await this.authority.snapshot();
    if (
      snapshot.mode !== 'CLOSED' ||
      snapshot.generation !== plan.generation ||
      snapshot.timeline_id !== plan.dataTimelineId ||
      snapshot.revision !== persisted.beginRevision
    )
      throw new IsolatedCoordinationError('COORDINATION_CONFLICT');
    return this.application.withClient(async (client) => {
      let committing = false;
      try {
        await verifySelectedCoordinationSchema(
          client,
          'application',
          this.application.config,
          this.profile,
        );
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('lock_timeout',$1,true),set_config('transaction_timeout','5s',true)",
          [`${this.application.config.lockMs}ms`],
        );
        const { rows } = await client.query<{
          evidence: Record<string, unknown>;
        }>('SELECT lc_app.m4b_apply_close($1::jsonb) AS evidence', [
          JSON.stringify(plan),
        ]);
        committing = true;
        const result = await client.query('COMMIT');
        committing = false;
        if (result.command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return rows[0].evidence;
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
  async observe(input: ClosePlan) {
    const plan = captureClosePlan(input);
    return this.application.withClient(async (client) => {
      await verifySelectedCoordinationSchema(
        client,
        'application',
        this.application.config,
        this.profile,
      );
      await client.query('BEGIN READ ONLY');
      try {
        const { rows } = await client.query<{
          evidence: Record<string, unknown>;
        }>('SELECT lc_app.m4b_observe_close($1::jsonb) AS evidence', [
          JSON.stringify(plan),
        ]);
        await client.query('COMMIT');
        return rows[0].evidence;
      } catch (error) {
        await client
          .query('ROLLBACK')
          .catch(() => this.application.discard(client));
        throw coordinationError(error);
      }
    });
  }
  async record(input: ClosePlan, step: 2 | 3) {
    const plan = captureClosePlan(input);
    const evidence = await this.observe(plan); // app client fully released first
    return this.authority.record(plan, step, evidence);
  }
  async complete(input: ClosePlan) {
    const plan = captureClosePlan(input);
    await this.observe(plan);
    return this.authority.complete(plan);
  }
  async close(input: ClosePlan) {
    const plan = captureClosePlan(input);
    let intent = await this.begin(plan);
    if (intent.phase === 'PREPARED') {
      await this.apply(plan);
      intent = await this.record(plan, 2);
    }
    if (intent.phase === 'APP_COMMITTED') intent = await this.record(plan, 3);
    if (intent.phase === 'VERIFIED') intent = await this.complete(plan);
    if (intent.phase !== 'COMPLETE')
      throw new IsolatedCoordinationError('RECOVERY_REQUIRED');
    await this.observe(plan); // no global success from a local completion alone
    return intent;
  }
  /** Read-only diagnosis; absent/possibly unapplied work is never called aborted.
   * Exact replay remains the only supported progress mechanism. */
  async recover(input: ClosePlan): Promise<RecoveryDecision> {
    if (!usesResumeCoordination(this.profile))
      throw new ApplicationPgError('DISABLED');
    let plan: ClosePlan;
    try {
      plan = captureClosePlan(input);
    } catch {
      return { outcome: 'VERIFIED_REJECTED_ABORTED', reason: 'INVALID_INPUT' };
    }
    try {
      const i = await this.inspect(plan);
      if (!i)
        return {
          outcome: 'PENDING_RECOVERY',
          reason: 'NO_DURABLE_INTENT_OBSERVED',
        };
      const valid = async () => {
        const s = await this.authority.snapshot();
        if (
          s.mode !== 'CLOSED' ||
          s.generation !== plan.generation ||
          s.timeline_id !== plan.dataTimelineId ||
          s.revision !==
            (
              BigInt(i.beginRevision) + (i.phase === 'COMPLETE' ? 1n : 0n)
            ).toString() ||
          s.last_event !==
            coordinationEventId(plan.intentId, i.phase === 'COMPLETE' ? 4 : 1)
        )
          throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      };
      await valid();
      try {
        await this.observe(plan);
      } catch (error) {
        if (
          i.phase === 'PREPARED' &&
          coordinationError(error) instanceof IsolatedCoordinationError
        ) {
          await valid();
          return {
            outcome: 'PENDING_RECOVERY',
            reason: 'APPLICATION_COMMIT_NOT_VERIFIED',
            phase: i.phase,
          };
        }
        throw error;
      }
      await valid();
      return {
        outcome:
          i.phase === 'COMPLETE' ? 'VERIFIED_COMMITTED' : 'PENDING_RECOVERY',
        reason: 'MATCHING_DURABLE_EVIDENCE',
        phase: i.phase,
      };
    } catch (error) {
      const safe = coordinationError(error),
        reason =
          safe instanceof IsolatedCoordinationError ? safe.code : safe.category;
      return {
        outcome: [
          'COORDINATION_CONFLICT',
          'INCONSISTENT_EVIDENCE',
          'AUTHORITY_STATE_INVALID',
          'SCHEMA_MISMATCH',
        ].includes(reason)
          ? 'INCONSISTENT_MANUAL_INTERVENTION'
          : 'PENDING_RECOVERY',
        reason,
      };
    }
  }
}
