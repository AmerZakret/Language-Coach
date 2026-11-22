import { randomUUID } from 'node:crypto';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import {
  coordinationError,
  IsolatedCoordinationError,
} from './isolated-coordination-contract';
import type { RecoveryDecision } from './resume-contract';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';

/** One bounded pass, no startup hook, lease expiry, new intent or ownership change. */
export class IsolatedRecoveryOrchestrator {
  private readonly workerId = randomUUID();
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly application: ApplicationDatabase,
    confirmation?: 'synthetic-m4d-recovery-tests',
    private readonly profile:
      | 'm4d-recovery'
      | 'wp1-runtime'
      | 'wp2-runtime' = 'm4d-recovery',
  ) {
    if (
      confirmation !== 'synthetic-m4d-recovery-tests' ||
      !['m4d-recovery', 'wp1-runtime', 'wp2-runtime'].includes(profile) ||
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
  }
  async runPending(deliveryId = randomUUID()): Promise<RecoveryDecision> {
    try {
      const pending = await this.authority.recoveryRead();
      if (!pending.length)
        return {
          outcome: 'PENDING_RECOVERY',
          reason: 'NO_PENDING_INTENT_OBSERVED',
        };
      return this.runIntent(pending[0].plan.intentId, deliveryId);
    } catch (error) {
      return this.failure(error);
    }
  }
  private failure(error: unknown): RecoveryDecision {
    const safe = coordinationError(error),
      reason =
        safe instanceof IsolatedCoordinationError ? safe.code : safe.category;
    return {
      outcome: [
        'INCONSISTENT_EVIDENCE',
        'COORDINATION_CONFLICT',
        'AUTHORITY_STATE_INVALID',
        'SCHEMA_MISMATCH',
        'RECOVERY_EXHAUSTED',
      ].includes(reason)
        ? 'INCONSISTENT_MANUAL_INTERVENTION'
        : 'PENDING_RECOVERY',
      reason,
    };
  }
  async runIntent(
    intentId: string,
    deliveryId = randomUUID(),
  ): Promise<RecoveryDecision> {
    let scoped: IsolatedAuthority | undefined;
    try {
      const rows = await this.authority.recoveryRead(intentId);
      if (!rows.length)
        return {
          outcome: 'PENDING_RECOVERY',
          reason: 'NO_DURABLE_INTENT_OBSERVED',
        };
      const prior = await this.authority.recoveryDelivery(deliveryId);
      const { plan } = rows[0],
        token = await this.authority.recoveryStart(
          intentId,
          deliveryId,
          prior?.workerId ?? this.workerId,
        );
      scoped = this.authority.usingDelivery(token);
      const existing = await this.authority.recoveryOutcome(deliveryId);
      if (existing && existing.outcome !== 'VERIFIED_COMMITTED')
        return { ...existing, intentId };
      if (this.profile === 'wp1-runtime' || this.profile === 'wp2-runtime') {
        // Reuse the witnessed exact-plan protocol, including both checkpoint
        // boundaries. The delivery capability still fences every authority write.
        let decision: RecoveryDecision;
        let unknown = false;
        try {
          await new IsolatedGenerationCoordinator(
            scoped,
            this.application,
            'synthetic-m4e-generation-tests',
            this.profile,
          ).control(plan);
          decision = {
            outcome: 'VERIFIED_COMMITTED',
            reason: 'MATCHING_DURABLE_EVIDENCE',
          };
        } catch (error) {
          unknown = coordinationError(error).category === 'UNKNOWN_COMMIT';
          decision = this.failure(error);
        }
        await this.authority.recoveryFinish(
          token,
          decision.outcome,
          decision.outcome === 'VERIFIED_COMMITTED'
            ? 'MATCHING_DURABLE_EVIDENCE'
            : decision.outcome === 'INCONSISTENT_MANUAL_INTERVENTION'
              ? 'EVIDENCE_CONFLICT'
              : unknown
                ? 'UNKNOWN_COMMIT'
                : 'RETRY_REQUIRED',
        );
        return { ...decision, intentId };
      }
      const c =
        plan.kind === 'CLOSE'
          ? new IsolatedCloseCoordinator(
              scoped,
              this.application,
              'synthetic-m4b-tests',
              'm4d-recovery',
            )
          : new IsolatedResumeCoordinator(
              scoped,
              this.application,
              'synthetic-m4c-resume-tests',
            );
      let decision = await (plan.kind === 'CLOSE'
        ? (c as IsolatedCloseCoordinator).recover(plan)
        : (c as IsolatedResumeCoordinator).recover(plan));
      let unknown = false;
      if (!existing && decision.outcome === 'PENDING_RECOVERY') {
        try {
          if (plan.kind === 'CLOSE')
            await (c as IsolatedCloseCoordinator).close(plan);
          else await (c as IsolatedResumeCoordinator).open(plan);
        } catch (error) {
          unknown = coordinationError(error).category === 'UNKNOWN_COMMIT';
          decision = this.failure(error);
        }
        if (!unknown)
          decision = await (plan.kind === 'CLOSE'
            ? (c as IsolatedCloseCoordinator).recover(plan)
            : (c as IsolatedResumeCoordinator).recover(plan));
      }
      const outcome =
        decision.outcome === 'VERIFIED_REJECTED_ABORTED'
          ? 'INCONSISTENT_MANUAL_INTERVENTION'
          : decision.outcome;
      await this.authority.recoveryFinish(
        token,
        outcome,
        outcome === 'VERIFIED_COMMITTED'
          ? 'MATCHING_DURABLE_EVIDENCE'
          : outcome === 'INCONSISTENT_MANUAL_INTERVENTION'
            ? 'EVIDENCE_CONFLICT'
            : unknown
              ? 'UNKNOWN_COMMIT'
              : 'RETRY_REQUIRED',
      );
      return { ...decision, outcome, intentId };
    } catch (error) {
      return { ...this.failure(error), intentId };
    } finally {
      await scoped?.close();
    }
  }
}
