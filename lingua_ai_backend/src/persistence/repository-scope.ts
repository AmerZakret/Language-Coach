import type { QueryResultRow } from 'pg';
import { ApplicationDatabase } from './application-database';
import {
  ApplicationTransactions,
  type FoundationTx,
} from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import type { CoordinationProfile } from './resume-migrations';
import {
  isIsolatedWriteTransactions,
  type IsolatedWriteTransactions,
} from './isolated-write-transaction';

export interface DisposableRepositoryScope {
  readonly disposableRepositoryBrand: unique symbol;
}
const scopes = new WeakMap<
  DisposableRepositoryScope,
  Pick<ApplicationTransactions, 'query'>
>();

// Fresh requests use ApplicationTransactions' store-local installation fence.
// This scope cannot establish an isolated migration or external-effect permit.
export function localFreshRepositoryScope(database: ApplicationDatabase) {
  if (
    database.config.profile !== 'local-fresh' ||
    database.config.role !== 'lc_app_runtime'
  )
    throw new ApplicationPgError('DISABLED');
  const transactions = new ApplicationTransactions(database);
  const scope = Object.freeze({}) as DisposableRepositoryScope;
  scopes.set(scope, transactions);
  return { scope, transactions };
}

// Read-only M4 catalog profile. The manager refuses non-RR/non-read-only work;
// PostgreSQL enforces READ ONLY. This is not a WriteTx or an admission grant.
export function isolatedReadRepositoryScope(
  database: ApplicationDatabase,
  profile: CoordinationProfile,
  confirmation?: 'synthetic-m6c-read-only',
) {
  if (confirmation !== 'synthetic-m6c-read-only')
    throw new ApplicationPgError('DISABLED');
  const transactions = new ApplicationTransactions(database, {
    confirmation,
    profile,
  });
  const scope = Object.freeze({}) as DisposableRepositoryScope;
  scopes.set(scope, transactions);
  return { scope, transactions };
}

/** A domain composition must retain the exact manager that owns this scope. */
export function assertIsolatedRepositoryScope(
  scope: DisposableRepositoryScope,
  transactions: IsolatedWriteTransactions,
) {
  if (
    !isIsolatedWriteTransactions(transactions) ||
    scopes.get(scope) !== transactions
  )
    throw new ApplicationPgError('DISABLED');
}

// A different, real fenced registry for M4-B. No callback/duck-typed query
// adapter can register. Original disposable M3 factories remain unchanged.
export function isolatedWriteRepositoryScope(
  transactions: IsolatedWriteTransactions,
  confirmation?: 'synthetic-m4b-tests',
) {
  if (
    confirmation !== 'synthetic-m4b-tests' ||
    !isIsolatedWriteTransactions(transactions)
  )
    throw new ApplicationPgError('DISABLED');
  const scope = Object.freeze({}) as DisposableRepositoryScope;
  scopes.set(scope, transactions);
  return scope;
}

// NOT a production admission/fence. No default opt-in, DI registration, HTTP flag
// or environment-based routing. M4 must supply a different fenced capability.
export function disposableRepositoryScope(
  database: ApplicationDatabase,
  confirmation?:
    | 'synthetic-users-lessons-tests'
    | 'synthetic-progress-tests'
    | 'synthetic-flashcards-tests'
    | 'synthetic-chat-tests'
    | 'synthetic-community-tests'
    | 'synthetic-community-reference-tests'
    | 'synthetic-progress-audit-read-tests',
) {
  const config = database.config;
  if (
    ![
      'synthetic-users-lessons-tests',
      'synthetic-progress-tests',
      'synthetic-flashcards-tests',
      'synthetic-chat-tests',
      'synthetic-community-tests',
      'synthetic-community-reference-tests',
      'synthetic-progress-audit-read-tests',
    ].includes(confirmation ?? '') ||
    !config.enabled ||
    config.role !==
      (confirmation === 'synthetic-progress-audit-read-tests'
        ? 'lc_app_audit'
        : confirmation === 'synthetic-community-reference-tests'
          ? 'lc_app_reference'
          : 'lc_app_runtime') ||
    !config.identity?.environment.startsWith('synthetic-')
  ) {
    throw new ApplicationPgError('DISABLED');
  }
  const scope = Object.freeze({}) as DisposableRepositoryScope;
  const transactions = new ApplicationTransactions(database);
  scopes.set(scope, transactions);
  return { scope, transactions };
}

export function repositoryQuery<R extends QueryResultRow>(
  scope: DisposableRepositoryScope,
  tx: FoundationTx,
  sql: string,
  values: unknown[] = [],
) {
  const transactions = scopes.get(scope);
  if (!transactions) throw new ApplicationPgError('DISABLED');
  return transactions.query<R>(tx, sql, values);
}
