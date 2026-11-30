import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import {
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ExtractJwt } from 'passport-jwt';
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
  PgUsersRepository,
  serializePgUser,
  userRecord,
} from './users.repository';
import { inactiveJwtScope } from './inactive-runtime-contract';
import {
  mutationOperationId,
  mutationRequestHash,
} from './mutation-receipts.repository';
import { ApplicationPgError } from './pg-errors';
import { dataProperties } from './domain-row-mapping';
import { mapPayloadJson } from './pg-row-mapping';
import { verifySelectedCoordinationSchema } from './resume-migrations';
import { isDeepStrictEqual } from 'node:util';
import type { R2EffectJournal } from './r2-effect-journal';

export type RealEffectKind =
  | 'upload'
  | 'flashcard'
  | 'chat'
  | 'writing'
  | 'pronunciation';
export interface EffectOperation {
  id: string;
  tenant: string;
  owner_id: string;
  kind: RealEffectKind;
  operation_id: string;
  request_sha256: string;
  plan: Record<string, unknown>;
  timeline_id: string;
  generation: string | number;
  state: 'PREPARED' | 'DISPATCHED' | 'RESULT' | 'COMPLETE' | 'UNKNOWN';
  dispatch_token: string | null;
  result: unknown;
}
/** Durable preparation/claim/result. A DISPATCHED/UNKNOWN row never implies retry.
 * SQL transactions end before I/O; known results can be committed without I/O.
 */
export class EffectJournal {
  readonly transactions: IsolatedWriteTransactions;
  readonly scope: ReturnType<typeof isolatedWriteRepositoryScope>;
  private readonly users: PgUsersRepository;
  private readonly jwt: JwtService;
  private readonly freshClaims = new WeakSet<EffectOperation>();
  constructor(
    readonly database: ApplicationDatabase,
    readonly authority: IsolatedAuthority,
    key: string,
    confirmation: 'isolated-wp2-only',
    readonly externalEvidence?: R2EffectJournal,
  ) {
    if (
      confirmation !== 'isolated-wp2-only' ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      process.env.NODE_ENV === 'production' ||
      !isIsolatedAuthority(authority, 'wp2-runtime', 'timeline_reader') ||
      database.config.role !== 'lc_app_runtime' ||
      !database.config.enabled ||
      typeof key !== 'string' ||
      key.length < 48 ||
      key.length > 256
    )
      throw new ApplicationPgError('DISABLED');
    this.transactions = new IsolatedWriteTransactions(
      database,
      authority,
      'synthetic-m4b-tests',
      'wp2-runtime',
    );
    this.scope = isolatedWriteRepositoryScope(
      this.transactions,
      'synthetic-m4b-tests',
    );
    this.users = new PgUsersRepository(this.scope);
    this.jwt = new JwtService({
      secret: key,
      verifyOptions: {
        algorithms: ['HS256'],
        ...inactiveJwtScope(database.config.identity!),
      },
    });
  }
  private async actor(bearer: string): Promise<string> {
    if (typeof bearer !== 'string' || bearer.length > 8192)
      throw new UnauthorizedException();
    const token = ExtractJwt.fromAuthHeaderAsBearerToken()({
      headers: { authorization: bearer },
    });
    let owner: string;
    try {
      if (!token) throw Error();
      const p = await this.jwt.verifyAsync<{ sub: unknown; exp: unknown }>(
        token,
      );
      if (
        typeof p.sub !== 'string' ||
        !/^[a-f0-9]{24}$/.test(p.sub) ||
        typeof p.exp !== 'number' ||
        !Number.isSafeInteger(p.exp) ||
        p.exp <= Date.now() / 1000
      )
        throw Error();
      owner = p.sub;
    } catch {
      throw new UnauthorizedException();
    }
    return owner;
  }
  async transact<T>(
    bearer: string,
    work: (tx: IsolatedWriteTx, owner: string) => Promise<T>,
  ): Promise<T> {
    const owner = await this.actor(bearer);
    const admission = await this.transactions.admit(owner);
    const result = await this.transactions.run(admission, async (tx) => {
      if (!(await this.users.findById(tx, owner)))
        return { absent: true as const };
      return { absent: false as const, value: await work(tx, owner) };
    });
    if (result.absent) throw new UnauthorizedException();
    return result.value;
  }
  async prepare(
    bearer: string,
    kind: RealEffectKind,
    key: string,
    input: Record<string, unknown>,
    plan: Record<string, unknown>,
  ) {
    if (
      !['upload', 'flashcard', 'chat', 'writing', 'pronunciation'].includes(
        kind,
      )
    )
      throw new ApplicationPgError('DISABLED');
    const canonical = mapPayloadJson(mapPayloadJson(input), true);
    if (!canonical || typeof canonical !== 'object' || Array.isArray(canonical))
      throw new ApplicationPgError('CONFIGURATION');
    const op = mutationOperationId(key),
      request = mutationRequestHash(canonical as Record<string, unknown>);
    const captured = mapPayloadJson(mapPayloadJson(plan), true);
    const result = await this.transact(bearer, async (tx, owner) => {
      const existing = await repositoryQuery<EffectOperation>(
        this.scope,
        tx,
        'SELECT * FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind=$2 AND operation_id=$3',
        [owner, kind, op],
      );
      if (existing.rows[0] && existing.rows[0].request_sha256 !== request)
        return null;
      if (kind === 'upload' && !existing.rowCount) {
        const receipt = await repositoryQuery(
          this.scope,
          tx,
          "SELECT 1 FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type='community-create' AND operation_id=$2",
          [owner, op],
        );
        if (receipt.rowCount) return null;
      }
      const r = await repositoryQuery<{ value: EffectOperation }>(
        this.scope,
        tx,
        'SELECT lc_app.wp2_effect_prepare($1,$2,$3,$4,$5,$6::jsonb) value',
        [randomUUID(), owner, kind, op, request, JSON.stringify(captured)],
      );
      return Object.freeze(r.rows[0].value);
    });
    if (!result) throw new ConflictException('Effect operation conflict');
    return result;
  }
  /** Read-only recovery observation. It grants no WriteTx and cannot bypass A0.
   * Orphan effects block normal admission, but not authenticated diagnosis.
   */
  async observe(
    bearer: string,
    kind: RealEffectKind,
    key: string,
    input?: Record<string, unknown>,
  ) {
    return (await this.inspect(bearer, kind, key, input)).operation;
  }
  async recoveryPrincipal(bearer: string, kind: RealEffectKind, key: string) {
    const { operation, user } = await this.inspect(bearer, kind, key);
    return operation && operation.state !== 'PREPARED'
      ? serializePgUser(userRecord(user))
      : undefined;
  }
  private async inspect(
    bearer: string,
    kind: RealEffectKind,
    key: string,
    input?: Record<string, unknown>,
  ) {
    const owner = await this.actor(bearer),
      operation = mutationOperationId(key);
    const request =
      input === undefined
        ? undefined
        : mutationRequestHash(
            mapPayloadJson(mapPayloadJson(input), true) as Record<
              string,
              unknown
            >,
          );
    const before = await this.authority.snapshot(),
      identity = this.database.config.identity!;
    if (
      before.mode !== 'OPEN' ||
      before.pending_intent_count !== '0' ||
      before.application_storage_identity !== identity.storageIdentity ||
      before.application_database_instance_id !== identity.databaseInstanceId
    )
      throw new ApplicationPgError('IDENTITY');
    const found = await this.database.withClient(async (client) => {
      await verifySelectedCoordinationSchema(
        client,
        'application',
        this.database.config,
        'wp2-runtime',
      );
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const user = await client.query<Record<string, unknown>>(
          'SELECT * FROM lc_app.users WHERE id=$1',
          [owner],
        );
        if (!user.rowCount) {
          await client.query('COMMIT');
          return { absent: true as const };
        }
        const control = await client.query<{ valid: boolean }>(
          'SELECT lc_app.wp1_read_binding($1::jsonb) valid',
          [JSON.stringify(before)],
        );
        if (control.rows[0]?.valid !== true)
          throw new ApplicationPgError('IDENTITY');
        const r = await client.query<EffectOperation>(
          'SELECT * FROM lc_app.wp2_effect_operations WHERE owner_id=$1 AND kind=$2 AND operation_id=$3',
          [owner, kind, operation],
        );
        await client.query('COMMIT');
        return {
          absent: false as const,
          value: r.rows[0] ?? null,
          user: user.rows[0],
        };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
    if (found.absent) throw new UnauthorizedException();
    if (!isDeepStrictEqual(before, await this.authority.snapshot()))
      throw new ApplicationPgError('IDENTITY');
    const value = found.value;
    if (
      value &&
      ((request !== undefined && value.request_sha256 !== request) ||
        value.timeline_id !== before.timeline_id ||
        String(value.generation) !== before.generation ||
        value.tenant !== identity.storageIdentity)
    )
      throw new ConflictException('Effect operation conflict');
    return { operation: value, user: found.user };
  }
  async recoverClaim(bearer: string, operation: EffectOperation) {
    return this.transact(bearer, async (tx, owner) => {
      const r = await repositoryQuery<{ value: EffectOperation }>(
        this.scope,
        tx,
        'SELECT lc_app.wp2_recover_claim($1,$2,$3,$4,$5) value',
        [
          operation.id,
          owner,
          operation.dispatch_token,
          randomUUID(),
          randomUUID(),
        ],
      );
      return r.rows[0].value;
    });
  }
  async read(bearer: string, id: string) {
    const result = await this.transact(bearer, async (tx, owner) => {
      const r = await repositoryQuery<EffectOperation>(
        this.scope,
        tx,
        'SELECT * FROM lc_app.wp2_effect_operations WHERE id=$1 AND owner_id=$2',
        [id, owner],
      );
      return r.rows[0] ?? null;
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }
  /** Called inside the typed authority permit, immediately before external I/O. */
  async claimExternalDispatch(operation: EffectOperation) {
    const evidence = this.externalEvidence;
    if (!evidence) return;
    if (!this.freshClaims.delete(operation)) return this.pending();
    const assertCurrent = async () => {
      const state = await this.authority.snapshot();
      if (
        state.mode !== 'OPEN' ||
        state.pending_intent_count !== '0' ||
        state.timeline_id !== operation.timeline_id ||
        state.generation !== String(operation.generation) ||
        state.application_storage_identity !== operation.tenant ||
        state.application_database_instance_id !==
          this.database.config.identity!.databaseInstanceId
      )
        throw new ApplicationPgError('IDENTITY');
    };
    await assertCurrent();
    if (!(await evidence.claim(operation))) return this.pending();
    await assertCurrent();
  }
  async claim(bearer: string, id: string) {
    const result = await this.transact(bearer, async (tx, owner) => {
      // A0 serializes this read; the security-definer transition independently locks
      // the row. Runtime deliberately has no UPDATE grant (even for FOR UPDATE).
      const r = await repositoryQuery<EffectOperation>(
        this.scope,
        tx,
        'SELECT * FROM lc_app.wp2_effect_operations WHERE id=$1 AND owner_id=$2',
        [id, owner],
      );
      if (!r.rows[0]) return null;
      if (r.rows[0].state !== 'PREPARED')
        return { claimed: false, operation: r.rows[0] };
      const token = randomUUID();
      const changed = await repositoryQuery<{ value: EffectOperation }>(
        this.scope,
        tx,
        'SELECT lc_app.wp2_effect_step($1,$2,$3,$4) value',
        [id, owner, token, 'DISPATCHED'],
      );
      return { claimed: true, operation: changed.rows[0].value };
    });
    if (!result) throw new UnauthorizedException();
    if (result.claimed && this.externalEvidence)
      this.freshClaims.add(result.operation);
    return result;
  }
  async result(
    bearer: string,
    operation: EffectOperation,
    result: unknown,
  ): Promise<EffectOperation> {
    const value = mapPayloadJson(mapPayloadJson(result), true);
    return this.transact(bearer, (tx, owner) =>
      this.record(tx, owner, operation, 'RESULT', value),
    );
  }
  async record(
    tx: IsolatedWriteTx,
    owner: string,
    operation: EffectOperation,
    target: 'RESULT' | 'COMPLETE' | 'UNKNOWN',
    result: unknown = null,
  ) {
    dataProperties(operation, [
      'id',
      'tenant',
      'owner_id',
      'kind',
      'operation_id',
      'request_sha256',
      'plan',
      'timeline_id',
      'generation',
      'state',
      'dispatch_token',
      'result',
      'created_at',
    ]);
    if (operation.owner_id !== owner || !operation.dispatch_token)
      throw new UnauthorizedException();
    if (target === 'RESULT' && (result === null || result === undefined))
      throw new ApplicationPgError('CONFIGURATION');
    const r = await repositoryQuery<{ value: EffectOperation }>(
      this.scope,
      tx,
      'SELECT lc_app.wp2_effect_step($1,$2,$3,$4,$5::jsonb) value',
      [
        operation.id,
        owner,
        operation.dispatch_token,
        target,
        result === null ? null : JSON.stringify(result),
      ],
    );
    return r.rows[0].value;
  }
  pending(): never {
    throw new ServiceUnavailableException({
      code: 'EFFECT_OUTCOME_PENDING',
      message:
        'The durable effect outcome requires observation; dispatch was not repeated.',
    });
  }
  // Persistence is not an execution capability. Real upload dispatch is owned
  // exclusively by EffectsMedia + the independent authority permit. Future
  // inference uses EffectsInference + its typed independent authority permit;
  // no generic I/O callback
  // may bypass that missing ownership/fencing boundary.
}
