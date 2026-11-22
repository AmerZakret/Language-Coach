import { randomUUID } from 'node:crypto';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { captureSealPlan, type SealPlan } from './generation-contract';
import {
  captureClosePlan,
  coordinationError,
  IsolatedCoordinationError,
  type ClosePlan,
} from './isolated-coordination-contract';
import {
  captureResumePlan,
  coordinationEventId,
  type ResumePlan,
  type RecoveryDecision,
} from './resume-contract';
import {
  verifySelectedCoordinationSchema,
  type CoordinationProfile,
} from './resume-migrations';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
/** Exact-plan synthetic coordinator. No INSTALL/import/adoption/lease takeover. */
export class IsolatedGenerationCoordinator {
  constructor(
    private readonly authority: IsolatedAuthority,
    private readonly application: ApplicationDatabase,
    confirmation?: 'synthetic-m4e-generation-tests',
    private readonly profile: Extract<
      CoordinationProfile,
      'm4e-generation' | 'wp1-runtime' | 'wp2-runtime'
    > = 'm4e-generation',
  ) {
    if (
      confirmation !== 'synthetic-m4e-generation-tests' ||
      !['m4e-generation', 'wp1-runtime', 'wp2-runtime'].includes(profile) ||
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
  private app(sql: string, values: unknown[] = [], write = false) {
    return this.application.withClient(async (c) => {
      let committing = false;
      try {
        await verifySelectedCoordinationSchema(
          c,
          'application',
          this.application.config,
          this.profile,
        );
        await c.query(
          write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        );
        await c.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('transaction_timeout','5s',true),set_config('synchronous_commit','on',true)",
        );
        const r = await c.query<{ evidence: Record<string, string> }>(
          sql,
          values,
        );
        committing = write;
        if ((await c.query('COMMIT')).command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        committing = false;
        return r.rows[0].evidence;
      } catch (error) {
        const e = coordinationError(error);
        if (
          committing &&
          (!e.sqlState ||
            ['TIMEOUT', 'CONNECTION', 'DATABASE'].includes(e.category))
        ) {
          this.application.discard(c);
          throw new IsolatedCoordinationError(
            'UNKNOWN_APPLICATION_COMMIT',
            'UNKNOWN_COMMIT',
          );
        }
        await c.query('ROLLBACK').catch(() => this.application.discard(c));
        throw e;
      }
    });
  }
  async planSeal() {
    const s = await this.authority.snapshot();
    if (s.mode !== 'MAINTENANCE' || s.pending_intent_count !== '0')
      throw new IsolatedCoordinationError('ADOPTION_REQUIRED');
    const source = await this.app('SELECT lc_app.m4e_source() AS evidence');
    return captureSealPlan({
      ...source,
      kind: 'SEAL',
      intentId: randomUUID(),
      coordinatorId: randomUUID(),
      environment: s.environment,
      authorityStorageIdentity: s.storage_identity,
      dataTimelineId: s.timeline_id,
      generation: s.generation,
      expectedRevision: s.revision,
      appEventId:
        source.sourceState === 'CLOSED'
          ? source.sourceLastEventId
          : randomUUID(),
      checkpointId: s.last_event,
    });
  }
  async beginSeal(input: SealPlan) {
    const p = captureSealPlan(input);
    await this.authority.snapshot();
    const i = await this.authority.sealMutation(p, 'begin');
    await this.authority.reconcileHighWater();
    return i;
  }
  private async current(p: SealPlan, raw = false) {
    const i = await this.authority.sealInspect(p);
    if (!i) throw new IsolatedCoordinationError('RECOVERY_REQUIRED');
    const s = raw
        ? await this.authority.checkpointObservation()
        : await this.authority.snapshot(),
      complete = i.phase === 'COMPLETE';
    if (
      s.mode !== 'MAINTENANCE' ||
      s.generation !== p.generation ||
      s.timeline_id !== p.dataTimelineId ||
      s.revision !==
        (BigInt(i.beginRevision) + (complete ? 1n : 0n)).toString() ||
      s.last_event !== coordinationEventId(p.intentId, complete ? 4 : 1)
    )
      throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
    return i;
  }
  async applySeal(input: SealPlan) {
    const p = captureSealPlan(input);
    await this.current(p);
    return this.app(
      'SELECT lc_app.m4e_apply_seal($1::jsonb) AS evidence',
      [JSON.stringify(p)],
      true,
    );
  }
  async observeSeal(input: SealPlan) {
    const p = captureSealPlan(input);
    await this.current(p);
    return this.app('SELECT lc_app.m4e_observe_seal($1::jsonb) AS evidence', [
      JSON.stringify(p),
    ]);
  }
  async recordSeal(input: SealPlan, step: 2 | 3) {
    const p = captureSealPlan(input),
      e = await this.observeSeal(p);
    return this.authority.sealMutation(p, 'record', step, e);
  }
  async completeSeal(input: SealPlan) {
    const p = captureSealPlan(input);
    await this.observeSeal(p);
    const i = await this.authority.sealMutation(p, 'complete');
    await this.authority.reconcileHighWater();
    return i;
  }
  async seal(input: SealPlan) {
    const p = captureSealPlan(input);
    let i = await this.beginSeal(p);
    if (i.phase === 'PREPARED') {
      await this.applySeal(p);
      i = await this.recordSeal(p, 2);
    }
    if (i.phase === 'APP_COMMITTED') i = await this.recordSeal(p, 3);
    if (i.phase === 'VERIFIED') i = await this.completeSeal(p);
    await this.observeSeal(p);
    await this.current(p);
    return i;
  }
  async recoverSeal(input: SealPlan): Promise<RecoveryDecision> {
    let p: SealPlan;
    try {
      p = captureSealPlan(input);
    } catch {
      return { outcome: 'VERIFIED_REJECTED_ABORTED', reason: 'INVALID_INPUT' };
    }
    try {
      const i = await this.current(p, true);
      await this.authority.reconcileHighWater();
      if (i.phase !== 'PREPARED') await this.observeSeal(p);
      else {
        try {
          await this.observeSeal(p);
        } catch (error) {
          const e = coordinationError(error);
          if (
            !(e instanceof IsolatedCoordinationError) ||
            e.code !== 'INCONSISTENT_EVIDENCE'
          )
            throw error;
          const source = await this.app(
            'SELECT lc_app.m4e_source() AS evidence',
          );
          if (
            source.sourceTimelineId !== p.sourceTimelineId ||
            source.sourceGeneration !== p.sourceGeneration ||
            source.sourceLastEventId !== p.sourceLastEventId ||
            source.expectedControlVersion !== p.expectedControlVersion ||
            source.sourceState !== p.sourceState ||
            source.inventorySha256 !== p.inventorySha256
          )
            throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
        }
      }
      await this.current(p);
      return {
        outcome:
          i.phase === 'COMPLETE' ? 'VERIFIED_COMMITTED' : 'PENDING_RECOVERY',
        reason: 'MATCHING_DURABLE_EVIDENCE',
        intentId: p.intentId,
        phase: i.phase,
      };
    } catch (error) {
      const e = coordinationError(error),
        reason = e instanceof IsolatedCoordinationError ? e.code : e.category;
      return {
        outcome: [
          'INCONSISTENT_EVIDENCE',
          'HIGH_WATER_CONFLICT',
          'AUTHORITY_STATE_INVALID',
          'SCHEMA_MISMATCH',
        ].includes(reason)
          ? 'INCONSISTENT_MANUAL_INTERVENTION'
          : 'PENDING_RECOVERY',
        reason,
        intentId: p.intentId,
      };
    }
  }
  async control(input: ClosePlan | ResumePlan) {
    let p: Readonly<ClosePlan | ResumePlan>;
    try {
      const d = Object.getOwnPropertyDescriptors(input);
      p =
        d.kind?.value === 'OPEN'
          ? captureResumePlan(input)
          : captureClosePlan(input);
    } catch {
      throw new IsolatedCoordinationError('INVALID_COORDINATION_PLAN');
    }
    const existing =
      p.kind === 'OPEN'
        ? await this.authority.inspectResume(p)
        : await this.authority.inspect(p);
    if (existing) {
      const s = await this.authority.checkpointObservation(),
        complete = existing.phase === 'COMPLETE';
      if (
        s.generation !== p.generation ||
        s.timeline_id !== p.dataTimelineId ||
        s.revision !==
          (BigInt(existing.beginRevision) + (complete ? 1n : 0n)).toString() ||
        s.last_event !== coordinationEventId(p.intentId, complete ? 4 : 1) ||
        s.mode !== (p.kind === 'OPEN' && complete ? 'OPEN' : 'CLOSED')
      )
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      await this.authority.reconcileHighWater();
    } else await this.authority.snapshot();
    const c =
      p.kind === 'OPEN'
        ? new IsolatedResumeCoordinator(
            this.authority,
            this.application,
            'synthetic-m4c-resume-tests',
            this.profile,
          )
        : new IsolatedCloseCoordinator(
            this.authority,
            this.application,
            'synthetic-m4b-tests',
            this.profile,
          );
    let i =
      p.kind === 'OPEN'
        ? await (c as IsolatedResumeCoordinator).begin(p)
        : await (c as IsolatedCloseCoordinator).begin(p);
    await this.authority.reconcileHighWater();
    if (i.phase === 'PREPARED') {
      if (p.kind === 'OPEN') {
        await (c as IsolatedResumeCoordinator).apply(p);
        i = await (c as IsolatedResumeCoordinator).record(p, 2);
      } else {
        await (c as IsolatedCloseCoordinator).apply(p);
        i = await (c as IsolatedCloseCoordinator).record(p, 2);
      }
    }
    if (i.phase === 'APP_COMMITTED')
      i =
        p.kind === 'OPEN'
          ? await (c as IsolatedResumeCoordinator).record(p, 3)
          : await (c as IsolatedCloseCoordinator).record(p, 3);
    if (i.phase === 'VERIFIED')
      i =
        p.kind === 'OPEN'
          ? await (c as IsolatedResumeCoordinator).complete(p)
          : await (c as IsolatedCloseCoordinator).complete(p);
    await this.authority.reconcileHighWater();
    if (p.kind === 'OPEN') await (c as IsolatedResumeCoordinator).observe(p);
    else await (c as IsolatedCloseCoordinator).observe(p);
    await this.authority.snapshot();
    return i;
  }
  async recoverPending(): Promise<RecoveryDecision> {
    let scoped: IsolatedAuthority | undefined;
    try {
      const plans = await this.authority.sealPending();
      if (!plans.length)
        return {
          outcome: 'PENDING_RECOVERY',
          reason: 'NO_SUPPORTED_PENDING_SEAL',
        };
      const p = plans[0],
        t = await this.authority.recoveryStart(
          p.intentId,
          randomUUID(),
          randomUUID(),
        );
      scoped = this.authority.usingDelivery(t);
      const c = new IsolatedGenerationCoordinator(
        scoped,
        this.application,
        'synthetic-m4e-generation-tests',
        this.profile,
      );
      let d = await c.recoverSeal(p);
      if (d.outcome === 'PENDING_RECOVERY') {
        await c.seal(p);
        d = await c.recoverSeal(p);
      }
      await this.authority.recoveryFinish(
        t,
        d.outcome,
        d.outcome === 'VERIFIED_COMMITTED'
          ? 'MATCHING_DURABLE_EVIDENCE'
          : d.outcome === 'INCONSISTENT_MANUAL_INTERVENTION'
            ? 'EVIDENCE_CONFLICT'
            : 'RETRY_REQUIRED',
      );
      return d;
    } catch (error) {
      const e = coordinationError(error),
        reason = e instanceof IsolatedCoordinationError ? e.code : e.category;
      return {
        outcome: [
          'INCONSISTENT_EVIDENCE',
          'HIGH_WATER_CONFLICT',
          'AUTHORITY_STATE_INVALID',
          'SCHEMA_MISMATCH',
          'IDENTITY',
          'PERMISSION',
          'RECOVERY_EXHAUSTED',
        ].includes(reason)
          ? 'INCONSISTENT_MANUAL_INTERVENTION'
          : 'PENDING_RECOVERY',
        reason,
      };
    } finally {
      await scoped?.close();
    }
  }
  install(): never {
    throw new IsolatedCoordinationError('INSTALL_ISOLATION_REQUIRED');
  }
  /** Read-only prerequisites, never an INSTALL authorization or completion. */
  async assessInstall(input: SealPlan) {
    const p = captureSealPlan(input),
      before = await this.current(p);
    if (before.phase !== 'COMPLETE')
      throw new IsolatedCoordinationError('RECOVERY_REQUIRED');
    const evidence = await this.observeSeal(p),
      after = await this.current(p);
    if (
      after.phase !== 'COMPLETE' ||
      after.requestSha256 !== before.requestSha256
    )
      throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
    return Object.freeze({
      status: 'BLOCKED_EXTERNAL_TRUST' as const,
      installAuthorized: false as const,
      importBindingAuthorized: false as const,
      sealIntentId: p.intentId,
      sealRequestSha256: after.requestSha256,
      sourceSchemaSha256: p.sourceSchemaSha256,
      evidence: Object.freeze({ ...evidence }),
      blockers: Object.freeze([
        'PRODUCTION_HIGH_WATER_RETENTION_UNPROVED',
        'OLD_ACTOR_PROCESS_CREDENTIAL_NETWORK_ISOLATION_UNPROVED',
        'INSTALL_IMPORT_RECONCILE_INTENTS_NOT_IMPLEMENTED',
        'EXTERNAL_OBJECT_VERSION_RECONCILIATION_UNPROVED',
      ]),
    });
  }
  importGeneration(): never {
    throw new IsolatedCoordinationError('INSTALL_ISOLATION_REQUIRED');
  }
}
