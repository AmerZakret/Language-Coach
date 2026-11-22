import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  HttpException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { IsolatedWriteTransactions } from './isolated-write-transaction';
import {
  isolatedWriteRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import {
  PgUsersRepository,
  serializePgUser,
  type NewUser,
} from './users.repository';
import { dataProperties } from './domain-row-mapping';
import { encodePayloadText } from './pg-row-mapping';
import { inactiveJwtScope } from './inactive-runtime-contract';
import { IDENTITY_V4 } from './pg-config';
import { maxLength, minLength } from 'class-validator';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const refusals = new WeakMap<ApplicationPgError, HttpException>();
function refuse(error: HttpException): never {
  const failure = new ApplicationPgError('ABORTED');
  refusals.set(failure, error);
  throw failure;
}
interface AllocationRow {
  user_id: string;
  recovery_sha256: string;
  request_sha256: string;
  data_timeline_id: string;
}

/** Durable request -> ObjectId mapping. Not generation issuance or an owner grant.
 * The requester must retain both a public operation key and a secret recovery token.
 * Tenant is the verified store identity; it is never selected by a request header.
 */
export class PrincipalAllocation {
  private readonly transactions: IsolatedWriteTransactions;
  private readonly scope: DisposableRepositoryScope;
  private readonly users: PgUsersRepository;
  private readonly jwt: JwtService;
  private readonly tenant: string;
  private readonly pin: Readonly<{
    dataTimelineId: string;
    generation: string;
  }>;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly authority: IsolatedAuthority,
    key: string,
    confirmation: 'isolated-wp1-only' | 'isolated-wp2-only',
    expected: { dataTimelineId: string; generation: string },
    profile: 'wp1-runtime' | 'wp2-runtime' = 'wp1-runtime',
  ) {
    dataProperties(expected, ['dataTimelineId', 'generation']);
    if (
      !['wp1-runtime', 'wp2-runtime'].includes(profile) ||
      confirmation !==
        (profile === 'wp2-runtime'
          ? 'isolated-wp2-only'
          : 'isolated-wp1-only') ||
      !isIsolatedAuthority(authority, profile, 'timeline_reader') ||
      database.config.role !== 'lc_app_runtime' ||
      !database.config.enabled ||
      !database.config.identity?.environment.startsWith('synthetic-') ||
      process.env.NODE_ENV === 'production' ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      typeof key !== 'string' ||
      key.length < 48 ||
      key.length > 256 ||
      !IDENTITY_V4.test(expected.dataTimelineId) ||
      !/^[1-9][0-9]{0,15}$/.test(expected.generation) ||
      BigInt(expected.generation) > 9007199254740990n
    )
      throw new ApplicationPgError('DISABLED');
    this.tenant = database.config.identity.storageIdentity;
    this.pin = Object.freeze({ ...expected });
    this.transactions = new IsolatedWriteTransactions(
      database,
      authority,
      'synthetic-m4b-tests',
      profile,
    );
    this.scope = isolatedWriteRepositoryScope(
      this.transactions,
      'synthetic-m4b-tests',
    );
    this.users = new PgUsersRepository(this.scope);
    this.jwt = new JwtService({
      secret: key,
      signOptions: {
        expiresIn: '7d',
        algorithm: 'HS256',
        ...inactiveJwtScope(database.config.identity),
      },
    });
  }
  async register(
    input: { name: string; email: string; password: string },
    operation: unknown,
    secret: unknown,
  ) {
    dataProperties(input, ['name', 'email', 'password']);
    const captured = Object.freeze({ ...input });
    if (
      typeof captured.name !== 'string' ||
      !captured.name.length ||
      !maxLength(captured.name, 100) ||
      typeof captured.email !== 'string' ||
      captured.email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(captured.email) ||
      captured.email.toLowerCase().endsWith('@guest.lingua.local') ||
      typeof captured.password !== 'string' ||
      !minLength(captured.password, 6) ||
      !maxLength(captured.password, 128)
    )
      throw new BadRequestException('Invalid allocation identity');
    // Validate representability before hashing or acquiring a database client.
    try {
      encodePayloadText(captured.name);
      encodePayloadText(captured.email);
      encodePayloadText(captured.password);
    } catch {
      throw new BadRequestException('Invalid allocation identity');
    }
    return this.allocate('register', captured, operation, secret);
  }
  guest(operation: unknown, secret: unknown) {
    return this.allocate('guest', Object.freeze({}), operation, secret);
  }
  private async allocate(
    kind: 'register' | 'guest',
    input: Readonly<{ name?: string; email?: string; password?: string }>,
    operation: unknown,
    secret: unknown,
  ) {
    if (
      typeof operation !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(operation) ||
      typeof secret !== 'string' ||
      !/^[a-f0-9]{64}$/.test(secret)
    )
      throw new BadRequestException({
        code: 'ALLOCATION_IDENTITY_REQUIRED',
        message: 'An operation key and secret allocation token are required.',
      });
    const recovery = digest(secret);
    const request = createHmac('sha256', secret)
      .update(
        JSON.stringify([
          this.tenant,
          kind,
          input.name ?? null,
          input.email ?? null,
          input.password ?? null,
        ]),
      )
      .digest('hex');
    // Expensive hashing happens outside A0; it is not the durable identity.
    const passwordHash =
      kind === 'register'
        ? await bcrypt.hash(input.password!, 10)
        : '!guest-no-password!';
    await this.assertCurrent();
    const admission = await this.transactions.admitAllocation();
    let id: string;
    try {
      id = await this.transactions.run(admission, async (tx) => {
        const result = await repositoryQuery<AllocationRow>(
          this.scope,
          tx,
          'SELECT user_id,recovery_sha256,request_sha256,data_timeline_id FROM lc_app.principal_allocations WHERE tenant=$1 AND kind=$2 AND operation_id=$3',
          [this.tenant, kind, operation],
        );
        const old = result.rows[0];
        if (old) {
          if (
            !timingSafeEqual(
              Buffer.from(old.recovery_sha256, 'hex'),
              Buffer.from(recovery, 'hex'),
            )
          )
            refuse(new UnauthorizedException('Allocation recovery denied'));
          if (old.request_sha256 !== request)
            refuse(new ConflictException('Allocation request conflict'));
          if (old.data_timeline_id !== this.transactions.timeline(tx))
            throw new ApplicationPgError('IDENTITY');
          const user = await this.users.findById(tx, old.user_id);
          if (
            !user ||
            user.isGuest !== (kind === 'guest') ||
            (kind === 'register' && user.email !== input.email)
          )
            throw new ApplicationPgError('IDENTITY');
          return user.id;
        }
        const userInput: NewUser =
          kind === 'register'
            ? { name: input.name!, email: input.email!, passwordHash }
            : {
                name: 'Guest User',
                email:
                  'guest-' +
                  digest(this.tenant + '\0' + operation).slice(0, 32) +
                  '@guest.lingua.local',
                passwordHash,
                isGuest: true,
              };
        const user = await this.users.create(tx, userInput);
        await repositoryQuery(
          this.scope,
          tx,
          'INSERT INTO lc_app.principal_allocations(tenant,kind,operation_id,recovery_sha256,request_sha256,user_id,data_timeline_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            this.tenant,
            kind,
            operation,
            recovery,
            request,
            user.id,
            this.transactions.timeline(tx),
          ],
        );
        return user.id;
      });
    } catch (error) {
      if (error instanceof ApplicationPgError)
        this.database.emit({
          event: 'transaction_failure',
          category: error.category,
        });
      if (error instanceof ApplicationPgError && refusals.has(error))
        throw refusals.get(error)!;
      if (error instanceof ApplicationPgError && error.category === 'UNIQUE')
        throw new ConflictException('Principal identity collision');
      throw error;
    }
    // Never issue a JWT solely from an uncertain commit or stale allocation record.
    const current = await this.transactions.admit(id);
    const user = await this.transactions.run(current, (tx) =>
      this.users.findById(tx, id),
    );
    if (!user) throw new UnauthorizedException('Allocation recovery denied');
    await this.assertCurrent();
    const profile = serializePgUser(user);
    if (
      typeof profile.totalXp !== 'number' ||
      typeof profile.streak !== 'number'
    )
      throw new ApplicationPgError('IDENTITY');
    return Object.freeze({
      access_token: this.jwt.sign({ sub: user.id, email: user.email }),
      user: { ...profile, totalXp: profile.totalXp, streak: profile.streak },
    });
  }
  private async assertCurrent() {
    const s = await this.authority.snapshot();
    if (
      s.mode !== 'OPEN' ||
      s.pending_intent_count !== '0' ||
      s.orphan_effect_count !== '0' ||
      s.timeline_id !== this.pin.dataTimelineId ||
      s.generation !== this.pin.generation
    )
      throw new ApplicationPgError('IDENTITY');
  }
}
