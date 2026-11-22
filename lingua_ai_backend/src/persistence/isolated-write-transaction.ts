import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ApplicationDatabase,
  activeApplicationTransaction,
} from './application-database';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import { captureFenceMetadata } from './coordination-contract';
import {
  checkedCoordinationProfile,
  usesResumeCoordination,
  verifySelectedCoordinationSchema,
  type CoordinationProfile,
} from './resume-migrations';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import {
  coordinationError,
  IsolatedCoordinationError,
  type CoordinationSnapshot,
} from './isolated-coordination-contract';

export interface IsolatedAdmission {
  readonly isolatedAdmissionBrand: unique symbol;
}
export interface IsolatedWriteTx extends FoundationTx {
  readonly isolatedWriteTransactionBrand: unique symbol;
}
interface Admission {
  owner: string | null;
  snapshot: Readonly<CoordinationSnapshot>;
}
interface State {
  client: PoolClient;
  active: boolean;
  busy: boolean;
  inOperation: boolean;
  failed: boolean;
  fenced: boolean;
  deadline: number;
  admission: Admission;
}
const managers = new WeakSet<IsolatedWriteTransactions>();
export const isIsolatedWriteTransactions = (value: IsolatedWriteTransactions) =>
  managers.has(value);

export class IsolatedWriteTransactions {
  private readonly admissions = new WeakMap<IsolatedAdmission, Admission>();
  private readonly states = new WeakMap<FoundationTx, State>();
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly authority: IsolatedAuthority,
    confirmation?: 'synthetic-m4b-tests',
    private readonly profile: CoordinationProfile = 'm4b',
  ) {
    if (
      confirmation !== 'synthetic-m4b-tests' ||
      database.config.role !== 'lc_app_runtime' ||
      !database.config.identity?.environment.startsWith('synthetic-') ||
      !isIsolatedAuthority(
        authority,
        profile === 'wp1-runtime' || profile === 'wp2-runtime'
          ? profile
          : undefined,
      )
    )
      throw new ApplicationPgError('DISABLED');
    checkedCoordinationProfile(profile);
    managers.add(this);
  }
  private check(
    snapshot: Readonly<CoordinationSnapshot>,
    pinned?: Readonly<CoordinationSnapshot>,
  ) {
    if (
      snapshot.mode !== 'OPEN' ||
      snapshot.pending_intent_count !== '0' ||
      snapshot.orphan_effect_count !== '0' ||
      snapshot.application_storage_identity !==
        this.database.config.identity!.storageIdentity ||
      snapshot.application_database_instance_id !==
        this.database.config.identity!.databaseInstanceId ||
      (pinned &&
        (snapshot.timeline_id !== pinned.timeline_id ||
          snapshot.generation !== pinned.generation ||
          snapshot.revision !== pinned.revision))
    )
      throw new IsolatedCoordinationError('AUTHORITY_CLOSED');
  }
  async admit(owner: string): Promise<IsolatedAdmission> {
    if (typeof owner !== 'string' || !/^[0-9a-f]{24}$/.test(owner))
      throw new IsolatedCoordinationError('INVALID_ADMISSION');
    const snapshot = await this.authority.snapshot();
    this.check(snapshot);
    const admission = Object.freeze({}) as IsolatedAdmission;
    this.admissions.set(admission, { owner, snapshot });
    return admission;
  }
  /** Separate pre-principal admission. It grants no existing-owner operations. */
  async admitAllocation(): Promise<IsolatedAdmission> {
    if (!['wp1-runtime', 'wp2-runtime'].includes(this.profile))
      throw new ApplicationPgError('DISABLED');
    const snapshot = await this.authority.snapshot();
    this.check(snapshot);
    const admission = Object.freeze({}) as IsolatedAdmission;
    this.admissions.set(admission, { owner: null, snapshot });
    return admission;
  }
  private state(tx: FoundationTx) {
    const state = this.states.get(tx);
    if (
      !state?.active ||
      state.failed ||
      !state.fenced ||
      state.busy ||
      Date.now() >= state.deadline ||
      activeApplicationTransaction.getStore() !== tx
    ) {
      if (state?.active) state.failed = true;
      throw new ApplicationPgError('TRANSACTION_USAGE');
    }
    return state;
  }
  /** @internal Repository dispatch only. Never hand this method/raw SQL to HTTP. */
  async query<R extends QueryResultRow = QueryResultRow>(
    tx: FoundationTx,
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const state = this.state(tx);
    if (
      !/^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.test(text) ||
      /;/.test(text)
    ) {
      state.failed = true;
      throw new ApplicationPgError('TRANSACTION_USAGE');
    }
    state.busy = true;
    try {
      return await state.client.query<R>(text, values);
    } catch (error) {
      state.failed = true;
      throw coordinationError(error);
    } finally {
      state.busy = false;
    }
  }
  owner(tx: IsolatedWriteTx) {
    const owner = this.state(tx).admission.owner;
    if (owner === null) {
      this.states.get(tx)!.failed = true;
      throw new ApplicationPgError('TRANSACTION_USAGE');
    }
    return owner;
  }
  timeline(tx: IsolatedWriteTx) {
    return this.state(tx).admission.snapshot.timeline_id;
  }
  async operation<T>(tx: IsolatedWriteTx, work: () => Promise<T>) {
    const state = this.state(tx);
    if (state.inOperation) {
      state.failed = true;
      throw new ApplicationPgError('TRANSACTION_USAGE');
    }
    state.inOperation = true;
    try {
      return await work();
    } catch (error) {
      state.failed = true;
      throw error;
    } finally {
      state.inOperation = false;
    }
  }
  run<T>(
    admission: IsolatedAdmission,
    work: (tx: IsolatedWriteTx) => Promise<T>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ) {
    return this.attempt(
      admission,
      work,
      Date.now() + this.budget(options.timeoutMs),
      options.signal,
    );
  }
  private budget(value?: number) {
    const budget = value ?? this.database.config.transactionMs;
    if (
      !Number.isSafeInteger(budget) ||
      budget < 1 ||
      budget > this.database.config.transactionMs
    )
      throw new ApplicationPgError('CONFIGURATION');
    return budget;
  }
  async retryDatabaseOnly<T>(
    admission: IsolatedAdmission,
    work: (tx: IsolatedWriteTx) => Promise<T>,
    policy: { sideEffects: 'none'; attempts: number },
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ) {
    if (
      policy.sideEffects !== 'none' ||
      !Number.isInteger(policy.attempts) ||
      policy.attempts < 1 ||
      policy.attempts > 12
    )
      throw new ApplicationPgError('CONFIGURATION');
    const deadline = Date.now() + this.budget(options.timeoutMs);
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.attempt(admission, work, deadline, options.signal);
      } catch (error) {
        const safe = coordinationError(error);
        if (
          !['SERIALIZATION', 'DEADLOCK'].includes(safe.category) ||
          attempt >= policy.attempts ||
          Date.now() + 25 >= deadline
        )
          throw safe;
        await delay(10, undefined, { signal: options.signal }).catch(() => {
          throw new ApplicationPgError('TIMEOUT');
        });
      }
    }
  }
  private async attempt<T>(
    token: IsolatedAdmission,
    work: (tx: IsolatedWriteTx) => Promise<T>,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const admission = this.admissions.get(token);
    if (!admission) throw new IsolatedCoordinationError('INVALID_ADMISSION');
    if (activeApplicationTransaction.getStore())
      throw new ApplicationPgError('TRANSACTION_USAGE');
    if (signal?.aborted || Date.now() >= deadline)
      throw new ApplicationPgError('TIMEOUT');
    this.check(await this.authority.snapshot(), admission.snapshot);
    if (signal?.aborted || Date.now() >= deadline)
      throw new ApplicationPgError('TIMEOUT');
    return this.database.withClient(
      async (client) => {
        const tx = Object.freeze({}) as IsolatedWriteTx;
        const state: State = {
          client,
          active: false,
          busy: false,
          inOperation: false,
          failed: false,
          fenced: false,
          deadline,
          admission,
        };
        this.states.set(tx, state);
        let committing = false,
          cancelled = false,
          began = false;
        let rejectDeadline: (error: ApplicationPgError) => void = () =>
          undefined;
        const expiry = new Promise<never>((_, reject) => {
          rejectDeadline = reject;
        });
        const cancel = () => {
          cancelled = true;
          state.active = false;
          this.database.discard(client);
          rejectDeadline(
            committing
              ? new IsolatedCoordinationError(
                  'UNKNOWN_APPLICATION_COMMIT',
                  'UNKNOWN_COMMIT',
                )
              : new ApplicationPgError('TIMEOUT'),
          );
        };
        const timer = setTimeout(cancel, Math.max(1, deadline - Date.now()));
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        const operation = async () => {
          try {
            await verifySelectedCoordinationSchema(
              client,
              'application',
              this.database.config,
              this.profile,
            );
            if (cancelled || Date.now() >= deadline)
              throw new ApplicationPgError('TIMEOUT');
            await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
            began = true;
            await client.query(
              "SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true),set_config('idle_in_transaction_session_timeout',$3,true),set_config('transaction_timeout',$4,true),set_config('synchronous_commit','on',true)",
              [
                `${this.database.config.lockMs}ms`,
                `${this.database.config.statementMs}ms`,
                `${this.database.config.idleTransactionMs}ms`,
                `${Math.max(1, deadline - Date.now())}ms`,
              ],
            );
            const control = await client.query<{ control_version: string }>(
              'SELECT control_version FROM lc_app.application_timeline_control WHERE singleton=$1',
              ['global'],
            );
            if (control.rowCount !== 1)
              throw new IsolatedCoordinationError('STALE_OR_CLOSED_FENCE');
            const m = captureFenceMetadata({
              dataTimelineId: admission.snapshot.timeline_id,
              authorityGeneration: admission.snapshot.generation,
              authorityRevision: admission.snapshot.revision,
              controlVersion: control.rows[0].control_version,
              storageIdentity: admission.snapshot.application_storage_identity,
              databaseInstanceId:
                admission.snapshot.application_database_instance_id,
            });
            await client.query(
              usesResumeCoordination(this.profile)
                ? 'SELECT lc_app.m4c_touch_fence($1::jsonb,$2::text,$3::text,$4::jsonb)'
                : 'SELECT lc_app.m4b_touch_fence($1::jsonb,$2::text,$3::text)',
              [
                JSON.stringify(m),
                admission.snapshot.environment,
                admission.snapshot.storage_identity,
                ...(usesResumeCoordination(this.profile)
                  ? [JSON.stringify(admission.snapshot.resume_admission)]
                  : []),
              ],
            );
            state.fenced = true;
            this.check(await this.authority.snapshot(), admission.snapshot);
            if (cancelled || signal?.aborted || Date.now() >= deadline)
              throw new ApplicationPgError('TIMEOUT');
            state.active = true;
            const result = await activeApplicationTransaction.run(tx, () =>
              work(tx),
            );
            if (state.failed) throw new ApplicationPgError('ABORTED');
            if (state.busy || state.inOperation)
              throw new ApplicationPgError('TRANSACTION_USAGE');
            state.active = false;
            this.check(await this.authority.snapshot(), admission.snapshot);
            if (cancelled || signal?.aborted || Date.now() >= deadline)
              throw new ApplicationPgError('TIMEOUT');
            committing = true;
            const committed = await client.query('COMMIT');
            committing = false;
            if (committed.command !== 'COMMIT')
              throw new ApplicationPgError('ABORTED');
            return result;
          } catch (error) {
            state.active = false;
            const safe = coordinationError(error);
            if (state.busy) this.database.discard(client);
            if (
              committing &&
              (!safe.sqlState ||
                ['CONNECTION', 'TIMEOUT', 'DATABASE'].includes(safe.category))
            ) {
              this.database.discard(client);
              throw new IsolatedCoordinationError(
                'UNKNOWN_APPLICATION_COMMIT',
                'UNKNOWN_COMMIT',
              );
            }
            if (began && !cancelled && !state.busy)
              await client
                .query('ROLLBACK')
                .catch(() => this.database.discard(client));
            throw safe;
          }
        };
        try {
          return await Promise.race([operation(), expiry]);
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          state.active = false;
          this.states.delete(tx);
        }
      },
      { deadline, signal },
    );
  }
}
