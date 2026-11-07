import { Client } from 'pg';
import { ApplicationPgError } from './pg-errors';
import {
  checkedIsolatedAuthorityConfig,
  verifyCoordinationSchema,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
import {
  captureClosePlan,
  coordinationError,
  IsolatedCoordinationError,
  type ClosePlan,
  type CoordinationIntent,
  type CoordinationSnapshot,
} from './isolated-coordination-contract';
const authorities = new WeakSet<IsolatedAuthority>();
export const isIsolatedAuthority = (value: IsolatedAuthority) =>
  authorities.has(value) &&
  Object.getPrototypeOf(value) === IsolatedAuthority.prototype;

/** Real synthetic DB only. No injected snapshot/mutation callbacks, cached OPEN,
 * active-authority URL, environment fallback, Nest provider or startup hook. */
export class IsolatedAuthority {
  private active = 0;
  private closed = false;
  private readonly clients = new Set<Client>();
  private readonly config: IsolatedAuthorityConfig;
  constructor(
    config: IsolatedAuthorityConfig,
    confirmation?: 'synthetic-m4b-tests',
  ) {
    if (confirmation !== 'synthetic-m4b-tests')
      throw new ApplicationPgError('DISABLED');
    this.config = checkedIsolatedAuthorityConfig(config);
    authorities.add(this);
  }
  private async connection<T>(
    work: (client: Client, commit: () => void) => Promise<T>,
  ): Promise<T> {
    if (this.closed) throw new ApplicationPgError('SHUTDOWN');
    if (this.active >= 4) throw new ApplicationPgError('TIMEOUT');
    this.active++;
    const client = new Client({
      connectionString: this.config.connectionString,
      connectionTimeoutMillis: 500,
      statement_timeout: 1000,
      query_timeout: 1500,
      application_name: 'synthetic-m4b-authority',
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    let committing = false,
      timedOut = false;
    client.on('error', () => undefined);
    this.clients.add(client);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        void client.end().catch(() => undefined);
        reject(
          committing
            ? new IsolatedCoordinationError(
                'UNKNOWN_AUTHORITY_COMMIT',
                'UNKNOWN_COMMIT',
              )
            : new ApplicationPgError('TIMEOUT'),
        );
      }, 5000);
    });
    try {
      return await Promise.race([
        (async () => {
          await client.connect();
          await verifyCoordinationSchema(client, 'authority', this.config);
          if (timedOut) throw new ApplicationPgError('TIMEOUT');
          return work(client, () => {
            committing = true;
          });
        })(),
        expired,
      ]);
    } catch (error) {
      const safe = coordinationError(error);
      if (
        committing &&
        (!safe.sqlState ||
          ['CONNECTION', 'TIMEOUT', 'DATABASE', 'UNKNOWN_COMMIT'].includes(
            safe.category,
          ))
      )
        throw new IsolatedCoordinationError(
          'UNKNOWN_AUTHORITY_COMMIT',
          'UNKNOWN_COMMIT',
        );
      throw safe;
    } finally {
      clearTimeout(timer);
      await client.end().catch(() => undefined);
      this.clients.delete(client);
      this.active--;
    }
  }
  async snapshot(): Promise<Readonly<CoordinationSnapshot>> {
    return this.connection(async (client) => {
      const { rows } = await client.query<CoordinationSnapshot>(
        'SELECT * FROM timeline_authority.coordination_state',
      );
      const s = rows[0];
      const counters = [
        'generation',
        'revision',
        'issued_count',
        'audit_count',
        'pending_intent_count',
        'pending_effect_count',
        'orphan_effect_count',
      ] as const;
      if (
        rows.length !== 1 ||
        !s ||
        s.environment !== this.config.environment ||
        s.storage_identity !== this.config.storageIdentity ||
        !s.is_primary ||
        !s.audit_valid ||
        !s.ledger_valid ||
        !s.binding_audit_valid ||
        s.coordination_protocol !== 2 ||
        !['OPEN', 'CLOSED', 'MAINTENANCE'].includes(s.mode) ||
        counters.some(
          (key) =>
            typeof s[key] !== 'string' ||
            !/^(0|[1-9][0-9]{0,15})$/.test(s[key]) ||
            BigInt(s[key]) > 9007199254740990n,
        ) ||
        s.generation === '0' ||
        BigInt(s.revision) < BigInt(s.generation) ||
        s.issued_count !== s.generation ||
        s.audit_count !== s.revision ||
        !s.application_storage_identity ||
        !s.application_database_instance_id
      )
        throw new IsolatedCoordinationError('AUTHORITY_STATE_INVALID');
      return Object.freeze({ ...s });
    });
  }
  private intent(value: CoordinationIntent, plan: ClosePlan) {
    const request = captureClosePlan(value?.request);
    const phases = { PREPARED: 2, APP_COMMITTED: 3, VERIFIED: 4, COMPLETE: 5 };
    if (
      value.intentId !== plan.intentId ||
      JSON.stringify(request) !== JSON.stringify(plan) ||
      value.actor !== 'timeline_operator' ||
      value.beginRevision !== (BigInt(plan.expectedRevision) + 1n).toString() ||
      !Object.hasOwn(phases, value.phase) ||
      value.nextStep !== phases[value.phase] ||
      !/^[0-9a-f]{64}$/.test(value.requestSha256)
    )
      throw new IsolatedCoordinationError('COORDINATION_CONFLICT');
    return Object.freeze({ ...value, request });
  }
  private async mutation(
    plan: ClosePlan,
    operation: 'begin' | 'record' | 'complete',
    step?: 2 | 3,
    evidence?: unknown,
  ) {
    const captured = captureClosePlan(plan);
    if (this.config.role !== 'timeline_operator')
      throw new ApplicationPgError('PERMISSION');
    return this.connection(async (client, commit) => {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('statement_timeout','1s',true),set_config('transaction_timeout','3s',true),set_config('synchronous_commit','on',true)",
        );
        const result =
          operation === 'begin'
            ? await client.query<{ result: CoordinationIntent }>(
                'SELECT timeline_authority.begin_coordination($1::jsonb) AS result',
                [JSON.stringify(captured)],
              )
            : operation === 'complete'
              ? await client.query<{ result: CoordinationIntent }>(
                  'SELECT timeline_authority.complete_coordination($1::jsonb) AS result',
                  [JSON.stringify(captured)],
                )
              : await client.query<{ result: CoordinationIntent }>(
                  'SELECT timeline_authority.record_coordination_step($1::jsonb,$2::int,$3::jsonb) AS result',
                  [JSON.stringify(captured), step, JSON.stringify(evidence)],
                );
        const intent = this.intent(result.rows[0].result, captured);
        commit();
        const committed = await client.query('COMMIT');
        if (committed.command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return intent;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }
  begin(plan: ClosePlan) {
    return this.mutation(plan, 'begin');
  }
  /** @internal Operator attestation, not cross-store SQL proof. Only the concrete
   * coordinator obtains evidence using fresh real application connections. */
  record(plan: ClosePlan, step: 2 | 3, evidence: unknown) {
    return this.mutation(plan, 'record', step, evidence);
  }
  complete(plan: ClosePlan) {
    return this.mutation(plan, 'complete');
  }
  async inspect(plan: ClosePlan) {
    const captured = captureClosePlan(plan);
    if (this.config.role !== 'timeline_operator')
      throw new ApplicationPgError('PERMISSION');
    return this.connection(async (client) => {
      const { rows } = await client.query<{ result: CoordinationIntent }>(
        `SELECT jsonb_build_object('intentId',intent_id,'request',request,'requestSha256',request_sha256,
        'beginRevision',begin_revision::text,'phase',phase,'nextStep',next_step,'actor',actor) AS result FROM timeline_authority.coordination_intents WHERE intent_id=$1`,
        [captured.intentId],
      );
      return rows.length === 0 ? null : this.intent(rows[0].result, captured);
    });
  }
  async close() {
    this.closed = true;
    await Promise.all(
      [...this.clients].map((client) => client.end().catch(() => undefined)),
    );
  }
}
