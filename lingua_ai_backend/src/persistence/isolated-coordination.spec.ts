import {
  captureClosePlan,
  coordinationError,
} from './isolated-coordination-contract';
import {
  isolatedAuthorityConfig,
  migrateIsolatedCoordination,
} from './coordination-migrations';
import type { ClientBase } from 'pg';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedWriteTransactions } from './isolated-write-transaction';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';

const plan = () => ({
  kind: 'CLOSE',
  intentId: '11111111-1111-4111-8111-111111111111',
  coordinatorId: '22222222-2222-4222-8222-222222222222',
  environment: 'synthetic-m4b',
  authorityStorageIdentity: 'synthetic-m4b-authority',
  appStorageIdentity: 'synthetic-m3a-app',
  appDatabaseInstanceId: '33333333-3333-4333-8333-333333333333',
  dataTimelineId: '44444444-4444-4444-8444-444444444444',
  generation: '1',
  expectedRevision: '2',
  expectedControlVersion: '0',
  appEventId: '55555555-5555-4555-8555-555555555555',
});
describe('inactive coordination admission and plan boundaries', () => {
  it('refuses unvalidated migration configuration before touching a client', async () => {
    await expect(
      migrateIsolatedCoordination(
        {} as ClientBase,
        'application',
        new ApplicationDatabase().config,
        'synthetic-m4b-tests',
      ),
    ).rejects.toMatchObject({ category: 'CONFIGURATION' });
  });
  it('captures immutable exact plans without retaining aliases', () => {
    const input = plan(),
      captured = captureClosePlan(input);
    input.expectedRevision = '99';
    expect(captured.expectedRevision).toBe('2');
    expect(Object.isFrozen(captured)).toBe(true);
  });
  it.each([
    null,
    {},
    { ...plan(), kind: 'OPEN' },
    { ...plan(), generation: '0' },
    { ...plan(), expectedRevision: '9007199254740989' },
    { ...plan(), expectedRevision: 2 },
    { ...plan(), expectedControlVersion: '-1' },
    { ...plan(), extra: true },
    { ...plan(), appEventId: "'; DROP TABLE x" },
    { ...plan(), [Symbol('extra')]: true },
  ])('refuses invalid or unsupported plans %#', (input) => {
    expect(() => captureClosePlan(input)).toThrow('INVALID_COORDINATION_PLAN');
  });
  it('never invokes getters and never exposes raw SQL/private errors', () => {
    let invoked = false;
    const input = Object.defineProperty(plan(), 'generation', {
      get: () => {
        invoked = true;
        throw Error('synthetic-private');
      },
    });
    expect(() => captureClosePlan(input)).toThrow('INVALID_COORDINATION_PLAN');
    expect(invoked).toBe(false);
    const error = Object.defineProperty({}, 'message', {
      get: () => {
        invoked = true;
        throw Error('synthetic-private');
      },
    });
    expect(coordinationError(error)).toBeInstanceOf(ApplicationPgError);
    expect(invoked).toBe(false);
    expect(
      coordinationError({ code: 'P0001', message: 'synthetic-private' })
        .message,
    ).not.toContain('synthetic-private');
  });
  it('has no production target or injected authority success path', () => {
    expect(() =>
      isolatedAuthorityConfig(
        'postgresql://invalid/production',
        'synthetic-m4b-tests',
      ),
    ).toThrow('APPLICATION_PG_CONFIGURATION');
    expect(
      () =>
        new IsolatedWriteTransactions(
          new ApplicationDatabase(),
          Object.create(IsolatedAuthority.prototype) as IsolatedAuthority,
          'synthetic-m4b-tests',
        ),
    ).toThrow('APPLICATION_PG_DISABLED');
  });
});
