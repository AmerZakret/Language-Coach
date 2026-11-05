// Test-only HTTP composition. Never import from application modules/providers.
import {
  BadRequestException,
  ServiceUnavailableException,
  ConflictException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import request from 'supertest';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { LessonsController } from '../lessons/lessons.controller';
import { LessonsService } from '../lessons/lessons.service';
import { ApplicationPgError } from './pg-errors';
import type { createDisposableUsersLessons } from './users-lessons.repositories';

export const HTTP_OWNER = 'aabbccddeeff001122334455';
export const HTTP_OTHER = 'bbccddeeff00112233445566';
export const HTTP_PASSWORD = 'synthetic-r1-password';
export interface HttpUsers {
  findById(id: string): Promise<unknown>;
  findByEmail(email: string): Promise<unknown>;
  create(
    name: string,
    email: string,
    passwordHash: string,
    isGuest?: boolean,
  ): Promise<unknown>;
  updateProfile(id: string, name?: string, language?: string): Promise<unknown>;
}
export interface HttpLessons {
  findOne(id: string): Promise<unknown>;
  findAll(language?: string, level?: string): Promise<unknown[]>;
}
export interface HttpCase {
  label: string;
  method: 'get' | 'post' | 'patch';
  path: string;
  body?: Record<string, unknown>;
  subject?: unknown;
  token?: 'bad' | 'expired';
  generatedIdentity?: boolean;
}
export interface HttpOutcome {
  status: number;
  body: unknown;
  claims?: { sub: string; email: string; lifetime: number };
}
export const httpCases: HttpCase[] = [
  { label: 'unauthorized', method: 'get', path: '/users/me' },
  { label: 'bad-token', method: 'get', path: '/users/me', token: 'bad' },
  {
    label: 'expired-token',
    method: 'get',
    path: '/users/me',
    subject: HTTP_OWNER,
    token: 'expired',
  },
  ...[
    HTTP_OWNER,
    HTTP_OTHER,
    HTTP_OWNER.toUpperCase(),
    'ffffffffffffffffffffffff',
    'invalid',
    null,
    7,
    true,
    {},
    ['id'],
  ].map(
    (subject, index): HttpCase => ({
      label: 'subject-' + index,
      method: 'get',
      path: '/users/me',
      subject,
    }),
  ),
  {
    label: 'profile-valid',
    method: 'patch',
    path: '/users/profile',
    subject: HTTP_OWNER,
    body: { name: 'Synthetic HTTP Updated', targetLanguage: 'German' },
  },
  {
    label: 'profile-owner-still-bound',
    method: 'patch',
    path: '/users/profile',
    subject: HTTP_OWNER,
    body: { userId: HTTP_OTHER, name: 'Takeover' },
  },
  {
    label: 'other-user-unchanged',
    method: 'get',
    path: '/users/me',
    subject: HTTP_OTHER,
  },
  ...[null, 7, false, [], '', 'x'.repeat(101)].map(
    (name, index): HttpCase => ({
      label: 'profile-name-' + index,
      method: 'patch',
      path: '/users/profile',
      subject: HTTP_OWNER,
      body: { name },
    }),
  ),
  ...[null, 7, 'unsupported'].map(
    (targetLanguage, index): HttpCase => ({
      label: 'profile-language-' + index,
      method: 'patch',
      path: '/users/profile',
      subject: HTTP_OWNER,
      body: { targetLanguage },
    }),
  ),
  {
    label: 'profile-privileged-fields',
    method: 'patch',
    path: '/users/profile',
    subject: HTTP_OWNER,
    body: {
      email: 'other@example.invalid',
      passwordHash: 'replacement',
      isGuest: true,
    },
  },
  {
    label: 'profile-empty',
    method: 'patch',
    path: '/users/profile',
    subject: HTTP_OWNER,
    body: {},
  },
  {
    label: 'login-valid',
    method: 'post',
    path: '/auth/login',
    body: { email: 'http-owner@example.invalid', password: HTTP_PASSWORD },
  },
  {
    label: 'login-case-sensitive',
    method: 'post',
    path: '/auth/login',
    body: { email: 'HTTP-OWNER@example.invalid', password: HTTP_PASSWORD },
  },
  {
    label: 'login-wrong-password',
    method: 'post',
    path: '/auth/login',
    body: { email: 'http-owner@example.invalid', password: 'synthetic-wrong' },
  },
  {
    label: 'login-numeric-email',
    method: 'post',
    path: '/auth/login',
    body: { email: 7, password: HTTP_PASSWORD },
  },
  {
    label: 'duplicate-registration',
    method: 'post',
    path: '/auth/register',
    body: {
      name: 'Synthetic Duplicate',
      email: 'http-owner@example.invalid',
      password: HTTP_PASSWORD,
    },
  },
  {
    label: 'register-reserved-domain',
    method: 'post',
    path: '/auth/register',
    body: {
      name: 'Synthetic Reserved',
      email: 'reserved@guest.lingua.local',
      password: HTTP_PASSWORD,
    },
  },
  {
    label: 'login-guest-domain',
    method: 'post',
    path: '/auth/login',
    body: { email: 'reserved@guest.lingua.local', password: HTTP_PASSWORD },
  },
  {
    label: 'register-invalid-type',
    method: 'post',
    path: '/auth/register',
    body: {
      name: false,
      email: 'new-http@example.invalid',
      password: HTTP_PASSWORD,
    },
  },
  {
    label: 'registration-valid',
    method: 'post',
    path: '/auth/register',
    generatedIdentity: true,
    body: {
      name: 'Synthetic Registered',
      email: 'new-http@example.invalid',
      password: HTTP_PASSWORD,
    },
  },
  {
    label: 'registration-repeat',
    method: 'post',
    path: '/auth/register',
    body: {
      name: 'Synthetic Registered',
      email: 'new-http@example.invalid',
      password: HTTP_PASSWORD,
    },
  },
  {
    label: 'guest-valid',
    method: 'post',
    path: '/auth/guest',
    generatedIdentity: true,
  },
  { label: 'lesson-public-detail', method: 'get', path: '/lessons/r1_http' },
  { label: 'lesson-missing', method: 'get', path: '/lessons/r1_missing' },
  {
    label: 'lesson-filter',
    method: 'get',
    path: '/lessons?targetLanguage=Spanish&level=R1',
  },
  {
    label: 'lesson-no-pagination',
    method: 'get',
    path: '/lessons?targetLanguage=es&level=R1&page=-1&limit=0',
  },
  {
    label: 'lesson-unknown-language',
    method: 'get',
    path: '/lessons?targetLanguage=unsupported&level=R1',
  },
  {
    label: 'lesson-level-array',
    method: 'get',
    path: '/lessons?targetLanguage=es&level=R1&level=Beginner',
  },
];

export async function createHttpHarness(
  users: HttpUsers,
  lessons: HttpLessons,
) {
  const secret = randomBytes(48).toString('base64');
  const module = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret, signOptions: { expiresIn: '7d' } }),
    ],
    controllers: [AuthController, UsersController, LessonsController],
    providers: [
      AuthService,
      JwtStrategy,
      { provide: UsersService, useValue: users },
      { provide: LessonsService, useValue: lessons },
      {
        provide: ConfigService,
        useValue: new ConfigService({ JWT_SECRET: secret }),
      },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.useLogger(false);
  // Match production HttpSecurity's DTO pipe, including its redacted error body.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      validationError: { target: false, value: false },
      exceptionFactory: () =>
        new BadRequestException({
          code: 'VALIDATION_FAILED',
          message: 'Input validation failed.',
        }),
    }),
  );
  await app.init();
  return { app, jwt: module.get(JwtService), users };
}
export async function observeHttp(
  harness: { app: INestApplication; jwt: JwtService; users: HttpUsers },
  item: HttpCase,
): Promise<HttpOutcome> {
  let call = request(harness.app.getHttpServer() as Server)
    [item.method](item.path)
    .timeout({ response: 5000, deadline: 10000 });
  if (item.token === 'bad')
    call = call.set('Authorization', 'Bearer synthetic-invalid-token');
  else if (Object.hasOwn(item, 'subject')) {
    const token = harness.jwt.sign(
      { sub: item.subject, email: 'http-owner@example.invalid' },
      item.token === 'expired' ? { expiresIn: -1 } : {},
    );
    call = call.set('Authorization', 'Bearer ' + token);
  }
  if (item.body !== undefined) call = call.send(item.body);
  const response = await call;
  const body = response.body as unknown;
  const outcome: HttpOutcome = { status: response.status, body };
  if (body && typeof body === 'object' && Object.hasOwn(body, 'access_token')) {
    const session = body as {
      access_token: unknown;
      user: Record<string, unknown>;
    };
    assert.equal(typeof session.access_token, 'string');
    const payload = harness.jwt.verify<{
      sub: string;
      email: string;
      iat: number;
      exp: number;
    }>(session.access_token as string);
    assert.equal(payload.sub, session.user.id);
    assert.equal(payload.email, session.user.email);
    assert.match(payload.sub, /^[0-9a-f]{24}$/);
    assert.equal(payload.exp - payload.iat, 604800);
    const persisted = (await harness.users.findById(payload.sub)) as {
      email: string;
    } | null;
    assert.ok(persisted);
    assert.equal(persisted.email, session.user.email);
    // No raw JWT, signing key or password hash is ever exported/logged.
    outcome.claims = {
      sub: payload.sub,
      email: payload.email,
      lifetime: 604800,
    };
    session.access_token = '<verified-jwt>';
    if (item.generatedIdentity) {
      session.user.id = '<new-object-id>';
      outcome.claims.sub = '<new-object-id>';
      if (session.user.isGuest === true) {
        assert.match(
          session.user.email as string,
          /^guest-[0-9a-f-]{36}@guest\.lingua\.local$/,
        );
        session.user.email = '<generated-guest-email>';
        outcome.claims.email = '<generated-guest-email>';
      }
    }
  }
  return outcome;
}

export function testOnlyPgHttpAdapters(
  repositories: ReturnType<typeof createDisposableUsersLessons>,
) {
  const { users, lessons, transactions } = repositories;
  const translate = (error: unknown): never => {
    if (error instanceof ApplicationPgError) {
      if (error.category === 'CHECK')
        throw new BadRequestException('Invalid persistence input');
      if (error.category === 'UNIQUE')
        throw new ConflictException('Email already registered');
    }
    // Proposed safe boundary; never leak a raw error or retry UNKNOWN_COMMIT.
    throw new ServiceUnavailableException({
      code: 'BACKEND_NOT_READY',
      message: 'Backend is not ready.',
    });
  };
  const run = async <T>(work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      return translate(error);
    }
  };
  return {
    users: {
      findById: (id: string) =>
        run(() =>
          transactions.run((tx) => users.findById(tx, id), { readOnly: true }),
        ),
      findByEmail: (email: string) =>
        run(() =>
          transactions.run((tx) => users.findByEmail(tx, email), {
            readOnly: true,
          }),
        ),
      create: (
        name: string,
        email: string,
        passwordHash: string,
        isGuest = false,
      ) =>
        run(() =>
          transactions.run((tx) =>
            users.create(tx, { name, email, passwordHash, isGuest }),
          ),
        ),
      updateProfile: (id: string, name?: string, targetLanguage?: string) =>
        run(() =>
          transactions.run((tx) =>
            users.updateProfile(tx, id, { name, targetLanguage }),
          ),
        ),
    },
    lessons: {
      findOne: (id: string) =>
        run(() =>
          transactions.run((tx) => lessons.findOne(tx, id), { readOnly: true }),
        ),
      findAll: (language?: string, level?: string) =>
        run(() =>
          transactions.run((tx) => lessons.findAll(tx, language, level), {
            readOnly: true,
          }),
        ),
    },
  };
}
