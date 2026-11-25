import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { randomUUID } from 'node:crypto';
import type { PrincipalAuthenticator } from '../auth/jwt-auth.guard';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import {
  PgUsersRepository,
  serializePgUser,
  type UserRecord,
} from './users.repository';

const guestSuffix = '@guest.lingua.local';

export type FreshAccountTransaction = <T>(
  work: (tx: FoundationTx) => Promise<T>,
  readOnly?: boolean,
) => Promise<T>;

export class FreshLocalAccounts implements PrincipalAuthenticator {
  constructor(
    private readonly users: PgUsersRepository,
    private readonly transact: FreshAccountTransaction,
    private readonly jwt: JwtService,
    private readonly identity: Readonly<{ issuer: string; audience: string }>,
  ) {}

  async register(name: string, email: string, password: string) {
    if (email.trim().toLowerCase().endsWith(guestSuffix))
      throw new BadRequestException('This email domain is reserved for guests');
    if (Buffer.byteLength(password, 'utf8') > 72)
      throw new BadRequestException('Password exceeds the bcrypt byte limit');
    const passwordHash = await hash(password, 12);
    const user = await this.transact((tx) =>
      this.users.create(tx, { name, email, passwordHash }),
    ).catch((error: unknown) => {
      // create() retries generated PK collisions itself. The remaining unique
      // constraint on this insert is the email; never adopt an existing user.
      if (error instanceof ApplicationPgError && error.category === 'UNIQUE')
        throw new ConflictException('Email already registered');
      throw error;
    });
    return this.session(user);
  }

  async login(email: string, password: string) {
    if (Buffer.byteLength(password, 'utf8') > 72)
      throw new UnauthorizedException('Invalid credentials');
    const user = await this.transact(
      (tx) => this.users.findByEmail(tx, email),
      true,
    );
    if (!user || user.isGuest || !(await compare(password, user.passwordHash)))
      throw new UnauthorizedException('Invalid credentials');
    return this.session(user);
  }

  async guest() {
    // The random input is never issued to the caller, and password login also
    // refuses guest rows regardless of the hash.
    const passwordHash = await hash(randomUUID(), 12);
    const user = await this.transact((tx) =>
      this.users.create(tx, {
        name: 'Guest User',
        email: `guest-${randomUUID()}${guestSuffix}`,
        passwordHash,
        isGuest: true,
      }),
    );
    return this.session(user);
  }

  async authenticate(authorization: unknown) {
    const token =
      typeof authorization === 'string' && authorization.length <= 8192
        ? /^Bearer ([A-Za-z0-9._-]+)$/i.exec(authorization)?.[1]
        : undefined;
    if (!token) throw new UnauthorizedException();
    let owner: string;
    try {
      const claims = await this.jwt.verifyAsync<{ sub: unknown; exp: unknown }>(
        token,
        { algorithms: ['HS256'], ...this.identity },
      );
      if (
        typeof claims.sub !== 'string' ||
        !/^[a-f0-9]{24}$/.test(claims.sub) ||
        typeof claims.exp !== 'number' ||
        !Number.isSafeInteger(claims.exp)
      )
        throw new UnauthorizedException();
      owner = claims.sub;
    } catch {
      throw new UnauthorizedException();
    }
    const user = await this.transact(
      (tx) => this.users.findById(tx, owner),
      true,
    );
    if (!user) throw new UnauthorizedException();
    return user;
  }

  private session(user: UserRecord) {
    return {
      access_token: this.jwt.sign({ email: user.email, sub: user.id }),
      user: serializePgUser(user),
    };
  }
}
