import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { IsolatedHighWater, isIsolatedHighWater } from './isolated-high-water';
import type { MediaLedgerEvidence } from './media-recovery-contract';
import {
  captureSealPlan,
  type SealPlan,
  type SealIntent,
} from './generation-contract';
import { IDENTITY_V4 } from './pg-config';
import type { RecoveryDecision } from './resume-contract';
import { ApplicationPgError } from './pg-errors';
import { mapPayloadJson } from './pg-row-mapping';
export const ASR_MODEL_ID =
  'faster-whisper-base@0c3dc4cad26687518c6d67003935c3839375afaf49351bb941d99d9de8236cc3';
import {
  checkedIsolatedAuthorityConfig,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
import {
  checkedCoordinationProfile,
  usesResumeCoordination,
  verifySelectedCoordinationSchema,
  type CoordinationProfile,
} from './resume-migrations';
import {
  captureResumePlan,
  type ResumePlan,
  type ResumeIntent,
} from './resume-contract';
import {
  captureClosePlan,
  coordinationError,
  IsolatedCoordinationError,
  type ClosePlan,
  type CoordinationIntent,
  type CoordinationSnapshot,
} from './isolated-coordination-contract';
const authorities = new WeakMap<
  IsolatedAuthority,
  Readonly<{
    profile: CoordinationProfile;
    role: IsolatedAuthorityConfig['role'];
  }>
>();
export interface RecoveryDelivery {
  readonly intentId: string;
  readonly deliveryId: string;
  readonly workerId: string;
  readonly epoch: string;
  readonly requestSha256: string;
}
const deliveries = new WeakMap<RecoveryDelivery, IsolatedAuthorityConfig>();
export const isIsolatedAuthority = (
  value: IsolatedAuthority,
  profile?: CoordinationProfile,
  role?: IsolatedAuthorityConfig['role'],
) =>
  authorities.has(value) &&
  (profile === undefined || authorities.get(value)?.profile === profile) &&
  (role === undefined || authorities.get(value)?.role === role) &&
  Object.getPrototypeOf(value) === IsolatedAuthority.prototype;

/** Real synthetic DB only. No injected snapshot/mutation callbacks, cached OPEN,
 * active-authority URL, environment fallback, Nest provider or startup hook. */
export class IsolatedAuthority {
  private active = 0;
  private closed = false;
  private readonly clients = new Set<Client>();
  private readonly config: IsolatedAuthorityConfig;
  private delivery?: RecoveryDelivery;
  constructor(
    config: IsolatedAuthorityConfig,
    confirmation?: 'synthetic-m4b-tests',
    private readonly profile: CoordinationProfile = 'm4b',
    private readonly highWater?: IsolatedHighWater,
  ) {
    if (confirmation !== 'synthetic-m4b-tests')
      throw new ApplicationPgError('DISABLED');
    this.config = checkedIsolatedAuthorityConfig(config);
    checkedCoordinationProfile(profile);
    if (
      ['m4e-generation', 'wp1-runtime', 'wp2-runtime'].includes(profile) &&
      (!highWater || !isIsolatedHighWater(highWater))
    )
      throw new ApplicationPgError('DISABLED');
    if (
      (profile === 'wp1-runtime' || profile === 'wp2-runtime') &&
      this.config.role === 'timeline_reader' &&
      !isIsolatedHighWater(highWater!, 'timeline_reader')
    )
      throw new ApplicationPgError('DISABLED');
    authorities.set(this, Object.freeze({ profile, role: this.config.role }));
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
          await verifySelectedCoordinationSchema(
            client,
            'authority',
            this.config,
            this.profile,
          );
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
  async checkpointObservation(): Promise<
    Readonly<CoordinationSnapshot & { authorityDatabase: string }>
  > {
    return this.connection(async (client) => {
      const { rows } = await client.query<CoordinationSnapshot>(
        usesResumeCoordination(this.profile)
          ? 'SELECT *,timeline_authority.m4c_open_gate_valid() AS resume_gate_valid,timeline_authority.m4c_admission() AS resume_admission FROM timeline_authority.coordination_state'
          : 'SELECT * FROM timeline_authority.coordination_state',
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
        (usesResumeCoordination(this.profile) &&
          s.resume_gate_valid !== true) ||
        !s.application_database_instance_id
      )
        throw new IsolatedCoordinationError('AUTHORITY_STATE_INVALID');
      if (usesResumeCoordination(this.profile) && s.mode === 'OPEN') {
        const a = s.resume_admission;
        if (
          !a ||
          !/^[-a-f0-9]{36}$/.test(a.intentId) ||
          !/^[-a-f0-9]{36}$/.test(a.appEventId) ||
          !/^[a-f0-9]{64}$/.test(a.requestSha256) ||
          !/^(0|[1-9][0-9]{0,15})$/.test(a.controlVersion)
        )
          throw new IsolatedCoordinationError('AUTHORITY_STATE_INVALID');
        Object.freeze(a);
      }
      return Object.freeze({ ...s, authorityDatabase: this.config.database });
    });
  }
  async snapshot(): Promise<Readonly<CoordinationSnapshot>> {
    const observed = await this.checkpointObservation();
    if (['m4e-generation', 'wp1-runtime', 'wp2-runtime'].includes(this.profile))
      await this.highWater!.assertObservation(observed);
    const { authorityDatabase, ...s } = observed;
    void authorityDatabase;
    return Object.freeze(s);
  }
  async reconcileHighWater() {
    if (
      !['m4e-generation', 'wp1-runtime', 'wp2-runtime'].includes(
        this.profile,
      ) ||
      this.config.role !== 'timeline_operator'
    )
      throw new ApplicationPgError('DISABLED');
    await this.highWater!.checkpoint(this);
    return this.snapshot();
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
        const result = [
          'm4d-recovery',
          'm4e-generation',
          'wp1-runtime',
          'wp2-runtime',
        ].includes(this.profile)
          ? await client.query<{ result: CoordinationIntent }>(
              'SELECT timeline_authority.m4d_progress($1::jsonb,$2::text,$3::int,$4::jsonb,$5::jsonb) AS result',
              [
                JSON.stringify(captured),
                operation,
                step ?? null,
                evidence === undefined ? null : JSON.stringify(evidence),
                this.delivery ? JSON.stringify(this.delivery) : null,
              ],
            )
          : operation === 'begin'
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
  private resumeIntent(value: ResumeIntent, plan: ResumePlan) {
    const request = captureResumePlan(value?.request),
      phases = { PREPARED: 2, APP_COMMITTED: 3, VERIFIED: 4, COMPLETE: 5 };
    if (
      value.intentId !== plan.intentId ||
      JSON.stringify(request) !== JSON.stringify(plan) ||
      value.actor !== 'timeline_operator' ||
      value.beginRevision !== (BigInt(plan.expectedRevision) + 1n).toString() ||
      !Object.hasOwn(phases, value.phase) ||
      value.nextStep !== phases[value.phase] ||
      !/^[a-f0-9]{64}$/.test(value.requestSha256)
    )
      throw new IsolatedCoordinationError('COORDINATION_CONFLICT');
    return Object.freeze({ ...value, request });
  }
  private requireResume() {
    if (
      !usesResumeCoordination(this.profile) ||
      this.config.role !== 'timeline_operator'
    )
      throw new ApplicationPgError('DISABLED');
  }
  async inspectResume(input: ResumePlan) {
    this.requireResume();
    const plan = captureResumePlan(input);
    return this.connection(async (client) => {
      const { rows } = await client.query<{ result: ResumeIntent }>(
        `SELECT jsonb_build_object('intentId',intent_id,'request',request,'requestSha256',request_sha256,'beginRevision',begin_revision::text,'phase',phase,'nextStep',next_step,'actor',actor) AS result FROM timeline_authority.coordination_intents WHERE intent_id=$1`,
        [plan.intentId],
      );
      return rows.length ? this.resumeIntent(rows[0].result, plan) : null;
    });
  }
  async latestClose() {
    this.requireResume();
    return this.connection(async (client) => {
      const { rows } = await client.query<{ request: ClosePlan }>(
        `SELECT i.request FROM timeline_authority.coordination_intents i CROSS JOIN timeline_authority.coordination_state s JOIN timeline_authority.coordination_steps p ON p.intent_id=i.intent_id AND p.step_no=4 WHERE i.phase='COMPLETE' AND i.request->>'kind'='CLOSE' AND s.mode='CLOSED' AND s.last_event=p.event_id AND s.revision=i.begin_revision+1`,
      );
      if (rows.length !== 1)
        throw new IsolatedCoordinationError('ADOPTION_REQUIRED');
      return captureClosePlan(rows[0].request);
    });
  }
  async sourceClose(input: ResumePlan) {
    this.requireResume();
    const plan = captureResumePlan(input);
    return this.connection(async (client) => {
      const { rows } = await client.query<{ request: ClosePlan }>(
        "SELECT request FROM timeline_authority.coordination_intents WHERE intent_id=$1 AND phase='COMPLETE' AND request->>'kind'='CLOSE'",
        [plan.sourceCloseIntentId],
      );
      if (rows.length !== 1)
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      const source = captureClosePlan(rows[0].request);
      if (
        source.appEventId !== plan.sourceCloseAppEventId ||
        source.generation !== plan.generation ||
        source.dataTimelineId !== plan.dataTimelineId
      )
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      return source;
    });
  }
  async effectsPlan() {
    this.requireResume();
    return this.connection(
      async (client) =>
        (
          await client.query<{ result: Record<string, unknown> }>(
            'SELECT timeline_authority.m4c_effects_plan() AS result',
          )
        ).rows[0].result,
    );
  }
  /** Typed model dispatch, with the same H0 owner-connection fence as uploads.
   * An unknown provider/persistence outcome leaves an orphan, never a retry lease.
   */
  async createInferenceEffect<T>(
    intent: {
      operationId: string;
      ownerHash: string;
      requestHash: string;
      model: string;
    },
    generate: () => Promise<T>,
    persist: (result: T) => Promise<void>,
  ): Promise<void> {
    if (
      this.closed ||
      this.profile !== 'wp2-runtime' ||
      this.config.role !== 'timeline_reader'
    )
      throw new ApplicationPgError('DISABLED');
    const captured = Object.freeze({ ...intent });
    if (
      !IDENTITY_V4.test(captured.operationId) ||
      !/^[a-f0-9]{64}$/.test(captured.ownerHash) ||
      !/^[a-f0-9]{64}$/.test(captured.requestHash) ||
      !['gemini-3.1-flash-lite', ASR_MODEL_ID].includes(captured.model)
    )
      throw new ApplicationPgError('CONFIGURATION');
    const s = await this.snapshot();
    if (
      s.mode !== 'OPEN' ||
      s.orphan_effect_count !== '0' ||
      s.pending_intent_count !== '0'
    )
      throw new ApplicationPgError('IDENTITY');
    if (this.active >= 4) throw new ApplicationPgError('TIMEOUT');
    this.active++;
    const client = new Client({
      connectionString: this.config.connectionString,
      connectionTimeoutMillis: 500,
      statement_timeout: 1000,
      query_timeout: 1500,
      application_name: 'synthetic-wp2-inference-effect',
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    client.on('error', () => undefined);
    this.clients.add(client);
    const effect = randomUUID();
    const deadline = setTimeout(() => {
      void client.end().catch(() => undefined);
    }, 45000);
    try {
      await client.connect();
      await verifySelectedCoordinationSchema(
        client,
        'authority',
        this.config,
        this.profile,
      );
      await client.query(
        'SELECT timeline_authority.begin_inference_effect($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          s.environment,
          s.storage_identity,
          s.timeline_id,
          s.generation,
          effect,
          captured.operationId,
          captured.ownerHash,
          captured.requestHash,
          captured.model,
        ],
      );
      const result = await generate();
      await client.query(
        'SELECT timeline_authority.wp2_record_result($1,$2::jsonb)',
        [effect, JSON.stringify(mapPayloadJson(result))],
      );
      await persist(result);
      await client.query('SELECT timeline_authority.finish_file_effect($1)', [
        effect,
      ]);
    } finally {
      // Even a provider timeout may have consumed quota remotely. No automatic
      // redispatch, no SETTLED before durable result, no fabricated compensation.
      clearTimeout(deadline);
      this.clients.delete(client);
      this.active--;
      await client.end().catch(() => undefined);
    }
  }
  /** Separate durable authority permit around an immutable upload. */
  async createObjectEffect<T>(
    record: {
      operationId: string;
      requestHash: string;
      id: string;
      publicName: string;
      environment: string;
      namespace: string;
      bucket: string;
      storageIdentity: string;
      key: string;
      ownerHash: string;
      sha256: string;
      bytes: number;
      contentType: string;
    },
    put: () => Promise<{
      version: string;
      sha256: string;
      size: number;
      contentType: string;
    }>,
    persist: (
      info: {
        version: string;
        sha256: string;
        size: number;
        contentType: string;
      },
      effectId: string,
    ) => Promise<T>,
  ): Promise<T> {
    if (
      this.profile !== 'wp2-runtime' ||
      this.config.role !== 'timeline_reader' ||
      this.closed
    )
      throw new ApplicationPgError('DISABLED');
    const captured = Object.freeze({ ...record });
    if (
      !/^[a-f0-9]{64}$/.test(captured.ownerHash) ||
      !/^[a-f0-9]{64}$/.test(captured.sha256) ||
      !Number.isInteger(captured.bytes) ||
      captured.bytes < 1 ||
      captured.bytes > 5242880 ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(captured.contentType)
    )
      throw new ApplicationPgError('CONFIGURATION');
    const s = await this.snapshot();
    if (
      s.mode !== 'OPEN' ||
      s.orphan_effect_count !== '0' ||
      s.pending_intent_count !== '0'
    )
      throw new ApplicationPgError('IDENTITY');
    if (this.active >= 4) throw new ApplicationPgError('TIMEOUT');
    this.active++;
    const client = new Client({
      connectionString: this.config.connectionString,
      connectionTimeoutMillis: 500,
      statement_timeout: 1000,
      query_timeout: 1500,
      application_name: 'synthetic-wp2-object-effect',
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    client.on('error', () => undefined);
    this.clients.add(client);
    const effectId = randomUUID();
    let permit = false,
      dispatched = false;
    const deadline = setTimeout(() => {
      void client.end().catch(() => undefined);
    }, 60000);
    try {
      await client.connect();
      await verifySelectedCoordinationSchema(
        client,
        'authority',
        this.config,
        this.profile,
      );
      await client.query(
        'SELECT timeline_authority.wp2_begin_upload($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',
        [
          s.environment,
          s.storage_identity,
          s.timeline_id,
          s.generation,
          effectId,
          captured.operationId,
          captured.ownerHash,
          captured.requestHash,
          JSON.stringify(captured),
        ],
      );
      permit = true;
      dispatched = true;
      const info = await put();
      if (
        info.sha256 !== captured.sha256 ||
        info.size !== captured.bytes ||
        info.contentType !== captured.contentType
      )
        throw new ApplicationPgError('IDENTITY');
      await client.query(
        'SELECT timeline_authority.object_record($1,$2,$3,$4)',
        [captured.id, effectId, 'STORED', info.version],
      );
      await client.query(
        'SELECT timeline_authority.wp2_record_result($1,$2::jsonb)',
        [effectId, JSON.stringify(mapPayloadJson(info))],
      );
      const result = await persist(info, effectId);
      await client.query('SELECT timeline_authority.finish_file_effect($1)', [
        effectId,
      ]);
      permit = false;
      return result;
    } catch (e) {
      // Only a definitely pre-dispatch failure may release a permit. A failed
      // socket/commit after dispatch retains durable uncertainty and blocks reuse.
      if (permit && !dispatched)
        await client
          .query('SELECT timeline_authority.finish_file_effect($1)', [effectId])
          .catch(() => undefined);
      throw e;
    } finally {
      clearTimeout(deadline);
      this.clients.delete(client);
      this.active--;
      await client.end().catch(() => undefined);
    }
  }
  /** Recover one exact operation. Never steals a live owner, resets a floor,
   * changes timeline/generation, or regenerates unknown external Gemini work. */
  async resumeEffect<T>(
    intent: {
      operationId: string;
      ownerHash: string;
      requestHash: string;
      model: string;
    },
    fence: () => Promise<void>,
    observeOrExecute: (known: T | undefined, effectId: string) => Promise<T>,
    persist: (result: T) => Promise<void>,
  ): Promise<boolean> {
    if (
      this.closed ||
      this.profile !== 'wp2-runtime' ||
      this.config.role !== 'timeline_reader' ||
      !IDENTITY_V4.test(intent.operationId) ||
      !/^[a-f0-9]{64}$/.test(intent.ownerHash) ||
      !/^[a-f0-9]{64}$/.test(intent.requestHash) ||
      !['gemini-3.1-flash-lite', ASR_MODEL_ID, 'upload-store'].includes(
        intent.model,
      )
    )
      throw new ApplicationPgError('DISABLED');
    const before = await this.snapshot();
    if (before.mode !== 'OPEN' || before.pending_intent_count !== '0')
      throw new ApplicationPgError('IDENTITY');
    if (this.active >= 4) throw new ApplicationPgError('TIMEOUT');
    this.active++;
    const client = new Client({
      connectionString: this.config.connectionString,
      connectionTimeoutMillis: 500,
      statement_timeout: 1000,
      query_timeout: 1500,
      application_name: 'synthetic-wp2-effect-recovery',
      options: '-c search_path=pg_catalog -c timezone=UTC',
    });
    client.on('error', () => undefined);
    this.clients.add(client);
    const deadline = setTimeout(() => {
      void client.end().catch(() => undefined);
    }, 60000);
    try {
      await client.connect();
      await verifySelectedCoordinationSchema(
        client,
        'authority',
        this.config,
        this.profile,
      );
      const r = await client.query<{
        value: { effectId: string; result: unknown; settled: boolean } | null;
      }>('SELECT timeline_authority.wp2_take_effect($1,$2,$3,$4,$5) value', [
        intent.operationId,
        intent.ownerHash,
        intent.requestHash,
        intent.model,
        randomUUID(),
      ]);
      const taken = r.rows[0].value;
      if (!taken) return false;
      // Multiple crashes must not deadlock one another's recovery. Normal
      // admission still rejects every orphan. Observe a replay-safe outcome
      // first only here; SETTLED describes external execution, not app COMPLETE.
      const observationFirst =
        !taken.settled && BigInt(before.orphan_effect_count) > 1n;
      if (!observationFirst) await fence();
      const known =
        taken.result === null
          ? undefined
          : (mapPayloadJson(taken.result, true) as T);
      const result = await observeOrExecute(known, taken.effectId);
      if (!taken.settled && intent.model === 'upload-store') {
        const info = result as {
          version: string;
          sha256: string;
          size: number;
          contentType: string;
        };
        const i = await client.query<{
          record: {
            id: string;
            publicName: string;
            sha256: string;
            bytes: number;
            contentType: string;
          };
        }>(
          'SELECT record FROM timeline_authority.wp2_upload_intents WHERE effect_id=$1',
          [taken.effectId],
        );
        const record = i.rows[0]?.record;
        if (
          !record ||
          info.sha256 !== record.sha256 ||
          info.size !== record.bytes ||
          info.contentType !== record.contentType
        )
          throw new ApplicationPgError('IDENTITY');
        const o = await client.query<{
          value: { status: string; version_id: string };
        }>('SELECT timeline_authority.object_lookup($1) value', [
          record.publicName,
        ]);
        if (o.rows[0]?.value?.status === 'PENDING')
          await client.query(
            'SELECT timeline_authority.object_record($1,$2,$3,$4)',
            [record.id, taken.effectId, 'STORED', info.version],
          );
        else if (
          !['STORED', 'LINKED'].includes(o.rows[0]?.value?.status) ||
          o.rows[0].value.version_id !== info.version
        )
          throw new ApplicationPgError('IDENTITY');
      }
      if (taken.settled) {
        if (
          JSON.stringify(mapPayloadJson(result)) !==
          JSON.stringify(mapPayloadJson(known))
        ) {
          // jsonb key ordering may differ; compare in PostgreSQL instead.
          const equal = await client.query<{ ok: boolean }>(
            'SELECT result=$2::jsonb ok FROM timeline_authority.wp2_effect_results WHERE effect_id=$1',
            [taken.effectId, JSON.stringify(mapPayloadJson(result))],
          );
          if (equal.rows[0]?.ok !== true)
            throw new ApplicationPgError('IDENTITY');
        }
      } else
        await client.query(
          'SELECT timeline_authority.wp2_record_result($1,$2::jsonb)',
          [taken.effectId, JSON.stringify(mapPayloadJson(result))],
        );
      if (observationFirst) {
        await client.query('SELECT timeline_authority.finish_file_effect($1)', [
          taken.effectId,
        ]);
        await fence();
      }
      await persist(result);
      if (!taken.settled && !observationFirst)
        await client.query('SELECT timeline_authority.finish_file_effect($1)', [
          taken.effectId,
        ]);
      return true;
    } finally {
      clearTimeout(deadline);
      this.clients.delete(client);
      this.active--;
      await client.end().catch(() => undefined);
    }
  }
  /** Read-only existing C2 journal. No effect claim/finish/adoption or SQL grants. */
  async mediaEvidence(id: string) {
    if (
      this.config.role !== 'timeline_operator' ||
      typeof id !== 'string' ||
      !IDENTITY_V4.test(id)
    )
      throw new ApplicationPgError('DISABLED');
    await this.snapshot();
    return this.connection(async (c) => {
      const r = await c.query<MediaLedgerEvidence>(
        `SELECT o.id,o.public_name,o.environment,o.namespace,o.bucket,o.storage_identity,o.object_key,
        o.timeline_id,o.generation::text,o.verified_timeline,o.verified_generation::text,o.owner_hash,o.sha256,o.bytes,o.content_type,o.version_id,o.status,
        o.create_effect,o.delete_effect,o.delete_operation,ce.status AS create_status,de.status AS delete_status,
        (ce.environment=o.environment AND ce.storage_identity=$2 AND ce.timeline_id=o.timeline_id AND ce.generation=o.generation AND ce.kind='upload-store'
          AND EXISTS(SELECT 1 FROM timeline_authority.file_effect_events e WHERE e.effect_id=ce.effect_id AND e.status='ACTIVE' AND e.actor='timeline_reader')
          AND EXISTS(SELECT 1 FROM timeline_authority.file_effect_events e WHERE e.effect_id=ce.effect_id AND e.status=ce.status)
          AND ((ce.status='ACTIVE' AND ce.finished_at IS NULL) OR (ce.status<>'ACTIVE' AND ce.finished_at IS NOT NULL))
          AND EXISTS(SELECT 1 FROM timeline_authority.object_binding b WHERE b.environment=o.environment AND b.namespace=o.namespace AND b.bucket=o.bucket AND b.storage_identity=o.storage_identity)) AS create_valid,
        (de.environment=o.environment AND de.storage_identity=$2 AND de.timeline_id=o.verified_timeline AND de.generation=o.verified_generation AND de.kind='upload-remove'
          AND EXISTS(SELECT 1 FROM timeline_authority.file_effect_events e WHERE e.effect_id=de.effect_id AND e.status='ACTIVE' AND e.actor='timeline_reader')
          AND EXISTS(SELECT 1 FROM timeline_authority.file_effect_events e WHERE e.effect_id=de.effect_id AND e.status=de.status)
          AND ((de.status='ACTIVE' AND de.finished_at IS NULL) OR (de.status<>'ACTIVE' AND de.finished_at IS NOT NULL))) AS delete_valid,
        (SELECT event FROM timeline_authority.object_events WHERE object_id=o.id ORDER BY sequence DESC LIMIT 1) AS last_event,
        (SELECT count(*)::text FROM (SELECT 1 FROM timeline_authority.object_events WHERE object_id=o.id LIMIT 10001) e) AS events_count,
        (SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(e) ORDER BY sequence)::text,'UTF8')),'hex') FROM (SELECT * FROM timeline_authority.object_events WHERE object_id=o.id ORDER BY sequence LIMIT 10001) e) AS events_sha256
        FROM timeline_authority.objects o JOIN timeline_authority.file_effects ce ON ce.effect_id=o.create_effect
        LEFT JOIN timeline_authority.file_effects de ON de.effect_id=o.delete_effect WHERE o.id=$1`,
        [id, this.config.storageIdentity],
      );
      if (r.rows[0] && Number(r.rows[0].events_count) > 10000)
        throw new ApplicationPgError('TIMEOUT');
      return r.rows[0] ? Object.freeze(r.rows[0]) : null;
    });
  }
  async objectObservation(
    name: string,
  ): Promise<Record<string, unknown> | null> {
    if (
      this.profile !== 'wp2-runtime' ||
      this.config.role !== 'timeline_reader' ||
      typeof name !== 'string' ||
      !/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(name)
    )
      throw new ApplicationPgError('DISABLED');
    await this.snapshot();
    return this.connection(
      async (c) =>
        (
          await c.query<{ value: Record<string, unknown> | null }>(
            'SELECT timeline_authority.object_lookup($1) value',
            [name],
          )
        ).rows[0].value,
    );
  }
  async assertObjectBinding(binding: {
    environment: string;
    namespace: string;
    bucket: string;
    storageIdentity: string;
  }) {
    if (
      this.profile !== 'wp2-runtime' ||
      this.config.role !== 'timeline_reader'
    )
      throw new ApplicationPgError('DISABLED');
    await this.snapshot();
    await this.connection(async (c) => {
      const r = await c.query<{ valid: boolean }>(
        'SELECT timeline_authority.object_binding_matches($1,$2,$3,$4) valid',
        [
          binding.environment,
          binding.namespace,
          binding.bucket,
          binding.storageIdentity,
        ],
      );
      if (r.rows[0]?.valid !== true) throw new ApplicationPgError('IDENTITY');
    });
  }
  async resumeMutation(
    input: ResumePlan,
    operation: 'begin' | 'record' | 'complete',
    step?: 2 | 3,
    evidence?: unknown,
  ) {
    this.requireResume();
    const plan = captureResumePlan(input);
    return this.connection(async (client, commit) => {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('transaction_timeout','3s',true),set_config('synchronous_commit','on',true)",
        );
        const sql = [
          'm4d-recovery',
          'm4e-generation',
          'wp1-runtime',
          'wp2-runtime',
        ].includes(this.profile)
          ? 'SELECT timeline_authority.m4d_progress($1::jsonb,$2::text,$3::int,$4::jsonb,$5::jsonb) AS result'
          : operation === 'begin'
            ? 'SELECT timeline_authority.begin_resume($1::jsonb) AS result'
            : operation === 'complete'
              ? 'SELECT timeline_authority.complete_resume($1::jsonb) AS result'
              : 'SELECT timeline_authority.record_resume_step($1::jsonb,$2::int,$3::jsonb) AS result';
        const { rows } = await client.query<{ result: ResumeIntent }>(
          sql,
          [
            'm4d-recovery',
            'm4e-generation',
            'wp1-runtime',
            'wp2-runtime',
          ].includes(this.profile)
            ? [
                JSON.stringify(plan),
                operation,
                step ?? null,
                evidence === undefined ? null : JSON.stringify(evidence),
                this.delivery ? JSON.stringify(this.delivery) : null,
              ]
            : operation === 'record'
              ? [JSON.stringify(plan), step, JSON.stringify(evidence)]
              : [JSON.stringify(plan)],
        );
        const result = this.resumeIntent(rows[0].result, plan);
        commit();
        if ((await client.query('COMMIT')).command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }
  private requireRecovery() {
    if (
      ![
        'm4d-recovery',
        'm4e-generation',
        'wp1-runtime',
        'wp2-runtime',
      ].includes(this.profile) ||
      this.config.role !== 'timeline_operator'
    )
      throw new ApplicationPgError('DISABLED');
  }
  async recoveryRead(intentId?: string) {
    this.requireRecovery();
    if (
      intentId !== undefined &&
      (typeof intentId !== 'string' || !IDENTITY_V4.test(intentId))
    )
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    return this.connection(async (client) => {
      const { rows } = await client.query<{
        request: ClosePlan | ResumePlan;
        phase: string;
        request_sha256: string;
        actor: string;
      }>(
        intentId
          ? 'SELECT request,phase,request_sha256,actor FROM timeline_authority.coordination_intents WHERE intent_id=$1'
          : "SELECT i.request,i.phase,i.request_sha256,i.actor FROM timeline_authority.coordination_intents i WHERE i.phase<>'COMPLETE' OR (EXISTS(SELECT 1 FROM timeline_authority.recovery_deliveries d WHERE d.intent_id=i.intent_id) AND NOT EXISTS(SELECT 1 FROM timeline_authority.recovery_deliveries d JOIN timeline_authority.recovery_outcomes o ON o.delivery_id=d.delivery_id WHERE d.intent_id=i.intent_id AND o.outcome='VERIFIED_COMMITTED') AND EXISTS(SELECT 1 FROM timeline_authority.coordination_state s JOIN timeline_authority.coordination_steps p ON p.event_id=s.last_event WHERE p.intent_id=i.intent_id AND p.step_no=4 AND s.revision=i.begin_revision+1)) ORDER BY i.begin_revision LIMIT 2",
        intentId ? [intentId] : [],
      );
      if (rows.length > 1)
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      return rows.map((r) => {
        if (r.actor !== 'timeline_operator')
          throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
        const plan =
          r.request.kind === 'CLOSE'
            ? captureClosePlan(r.request)
            : captureResumePlan(r.request);
        return Object.freeze({
          plan,
          phase: r.phase,
          requestSha256: r.request_sha256,
        });
      });
    });
  }
  private recoverySql(sql: string, values: unknown[]) {
    this.requireRecovery();
    return this.connection(async (client, commit) => {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('lock_timeout','500ms',true),set_config('transaction_timeout','3s',true),set_config('synchronous_commit','on',true)",
        );
        const r = await client.query<{ result: unknown }>(sql, values);
        commit();
        if ((await client.query('COMMIT')).command !== 'COMMIT')
          throw new ApplicationPgError('ABORTED');
        return r.rows[0]?.result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }
  async recoveryStart(intentId: string, deliveryId: string, workerId: string) {
    this.requireRecovery();
    if (
      [intentId, deliveryId, workerId].some(
        (v) => typeof v !== 'string' || !IDENTITY_V4.test(v),
      )
    )
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    const t = (await this.recoverySql(
      'SELECT timeline_authority.m4d_start($1::jsonb) AS result',
      [JSON.stringify({ intentId, deliveryId, workerId })],
    )) as RecoveryDelivery;
    if (
      !t ||
      Object.keys(t).length !== 5 ||
      t.intentId !== intentId ||
      t.deliveryId !== deliveryId ||
      t.workerId !== workerId ||
      !/^[1-8]$/.test(t.epoch) ||
      !/^[a-f0-9]{64}$/.test(t.requestSha256)
    )
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    Object.freeze(t);
    deliveries.set(t, this.config);
    return t;
  }
  usingDelivery(token: RecoveryDelivery) {
    this.requireRecovery();
    if (deliveries.get(token) !== this.config)
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    const a = new IsolatedAuthority(
      this.config,
      'synthetic-m4b-tests',
      this.profile,
      this.highWater,
    );
    a.delivery = token;
    return a;
  }
  async recoveryFinish(
    token: RecoveryDelivery,
    outcome: RecoveryDecision['outcome'],
    reason:
      | 'MATCHING_DURABLE_EVIDENCE'
      | 'DATABASE_UNAVAILABLE'
      | 'EVIDENCE_CONFLICT'
      | 'RETRY_REQUIRED'
      | 'UNKNOWN_COMMIT',
  ) {
    this.requireRecovery();
    if (deliveries.get(token) !== this.config)
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    await this.recoverySql(
      'SELECT timeline_authority.m4d_finish($1::jsonb,$2::text,$3::text) AS result',
      [JSON.stringify(token), outcome, reason],
    );
  }
  async recoveryOutcome(deliveryId: string) {
    this.requireRecovery();
    if (typeof deliveryId !== 'string' || !IDENTITY_V4.test(deliveryId))
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    return this.connection(async (client) => {
      const r = await client.query<{
        outcome: RecoveryDecision['outcome'];
        reason: string;
      }>(
        'SELECT outcome,reason FROM timeline_authority.recovery_outcomes WHERE delivery_id=$1',
        [deliveryId],
      );
      return r.rows[0] ?? null;
    });
  }
  async recordImportAssessment(
    assessmentId: string,
    evidence: Record<string, string | boolean>,
  ) {
    this.requireRecovery();
    if (typeof assessmentId !== 'string' || !IDENTITY_V4.test(assessmentId))
      throw new IsolatedCoordinationError('INVALID_IMPORT_ASSESSMENT');
    await this.recoverySql(
      'SELECT timeline_authority.m4d_assess_import($1::jsonb,$2::jsonb) AS result',
      [
        JSON.stringify({ kind: 'ASSESS_IMPORT', assessmentId }),
        JSON.stringify(evidence),
      ],
    );
  }
  async recoveryDelivery(deliveryId: string) {
    this.requireRecovery();
    if (typeof deliveryId !== 'string' || !IDENTITY_V4.test(deliveryId))
      throw new IsolatedCoordinationError('INVALID_RECOVERY_DELIVERY');
    return this.connection(async (client) => {
      const r = await client.query<{ token: RecoveryDelivery }>(
        'SELECT token FROM timeline_authority.recovery_deliveries WHERE delivery_id=$1 AND actor=session_user',
        [deliveryId],
      );
      return r.rows[0]?.token ?? null;
    });
  }
  private requireGeneration() {
    this.requireRecovery();
    if (
      !['m4e-generation', 'wp1-runtime', 'wp2-runtime'].includes(this.profile)
    )
      throw new ApplicationPgError('DISABLED');
  }
  private sealIntent(v: SealIntent, p: SealPlan) {
    const r = captureSealPlan(v?.request),
      phases = { PREPARED: 2, APP_COMMITTED: 3, VERIFIED: 4, COMPLETE: 5 };
    if (
      v.intentId !== p.intentId ||
      JSON.stringify(r) !== JSON.stringify(p) ||
      v.actor !== 'timeline_operator' ||
      v.beginRevision !== (BigInt(p.expectedRevision) + 1n).toString() ||
      !Object.hasOwn(phases, v.phase) ||
      v.nextStep !== phases[v.phase] ||
      !/^[a-f0-9]{64}$/.test(v.requestSha256)
    )
      throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
    return Object.freeze({ ...v, request: r });
  }
  async sealInspect(input: SealPlan) {
    this.requireGeneration();
    const p = captureSealPlan(input);
    return this.connection(async (c) => {
      const r = await c.query<{ result: SealIntent }>(
        "SELECT jsonb_build_object('intentId',intent_id,'request',request,'requestSha256',request_sha256,'beginRevision',begin_revision::text,'phase',phase,'nextStep',next_step,'actor',actor) AS result FROM timeline_authority.coordination_intents WHERE intent_id=$1",
        [p.intentId],
      );
      return r.rows.length ? this.sealIntent(r.rows[0].result, p) : null;
    });
  }
  async sealPending() {
    this.requireGeneration();
    const rows = await this.connection(async (c) => {
      const r = await c.query<{
        request: SealPlan;
        phase: string;
        unfinished: boolean;
      }>(
        `SELECT i.request,i.phase,EXISTS(SELECT 1 FROM timeline_authority.recovery_deliveries d WHERE d.intent_id=i.intent_id AND d.epoch=(SELECT max(x.epoch) FROM timeline_authority.recovery_deliveries x WHERE x.intent_id=i.intent_id) AND NOT EXISTS(SELECT 1 FROM timeline_authority.recovery_outcomes o WHERE o.delivery_id=d.delivery_id AND o.outcome='VERIFIED_COMMITTED')) AS unfinished
        FROM timeline_authority.coordination_intents i WHERE i.request->>'kind'='SEAL' AND (i.phase<>'COMPLETE' OR EXISTS(SELECT 1 FROM timeline_authority.coordination_state s JOIN timeline_authority.coordination_steps p ON p.event_id=s.last_event WHERE p.intent_id=i.intent_id AND p.step_no=4 AND s.revision=i.begin_revision+1)) ORDER BY i.begin_revision LIMIT 2`,
      );
      if (r.rows.length > 1)
        throw new IsolatedCoordinationError('INCONSISTENT_EVIDENCE');
      return r.rows;
    });
    const row = rows[0];
    if (!row) return [];
    if (row.phase === 'COMPLETE' && !row.unfinished) {
      try {
        await this.snapshot();
        return [];
      } catch {
        /* Actual completion may lack its independent checkpoint. Recover exact evidence. */
      }
    }
    return [captureSealPlan(row.request)];
  }
  async sealMutation(
    input: SealPlan,
    operation: 'begin' | 'record' | 'complete',
    step?: 2 | 3,
    evidence?: unknown,
  ) {
    this.requireGeneration();
    const p = captureSealPlan(input);
    const r = (await this.recoverySql(
      'SELECT timeline_authority.m4d_progress($1::jsonb,$2::text,$3::integer,$4::jsonb,$5::jsonb) AS result',
      [
        JSON.stringify(p),
        operation,
        step ?? null,
        evidence === undefined ? null : JSON.stringify(evidence),
        this.delivery ? JSON.stringify(this.delivery) : null,
      ],
    )) as SealIntent;
    return this.sealIntent(r, p);
  }
  async close() {
    this.closed = true;
    await Promise.all(
      [...this.clients].map((client) => client.end().catch(() => undefined)),
    );
  }
}
