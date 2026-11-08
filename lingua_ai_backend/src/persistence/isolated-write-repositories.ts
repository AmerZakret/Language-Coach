import type { CoordinationProfile } from './resume-migrations';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority } from './isolated-authority';
import {
  IsolatedWriteTransactions,
  type IsolatedWriteTx,
} from './isolated-write-transaction';
import { isolatedWriteRepositoryScope } from './repository-scope';
import { isolatedDatabaseDomains } from './isolated-domain-repositories';
import { PgUsersRepository, type ProfilePatch } from './users.repository';
import {
  PgProgressesRepository,
  PgProgressResetsRepository,
  type CompletionInput,
} from './progress.repositories';

/** Database-only, principal-bound subset. No raw repository/scope, arbitrary
 * provider/effect callback, registration, media or production routing is exposed. */
export function createIsolatedWriteRepositories(
  database: ApplicationDatabase,
  authority: IsolatedAuthority,
  confirmation?: 'synthetic-m4b-tests',
  profile: CoordinationProfile = 'm4b',
) {
  const transactions = new IsolatedWriteTransactions(
    database,
    authority,
    confirmation,
    profile,
  );
  const scope = isolatedWriteRepositoryScope(transactions, confirmation);
  const users = new PgUsersRepository(scope),
    progresses = new PgProgressesRepository(scope),
    resets = new PgProgressResetsRepository(scope);
  return Object.freeze({
    transactions,
    ...isolatedDatabaseDomains(transactions, scope),
    me: (tx: IsolatedWriteTx) =>
      transactions.operation(tx, () =>
        users.findById(tx, transactions.owner(tx)),
      ),
    profile: (tx: IsolatedWriteTx, patch: ProfilePatch) =>
      transactions.operation(tx, () =>
        users.updateProfile(tx, transactions.owner(tx), patch),
      ),
    complete: (tx: IsolatedWriteTx, input: CompletionInput) =>
      transactions.operation(tx, () =>
        progresses.complete(tx, transactions.owner(tx), input),
      ),
    reset: (tx: IsolatedWriteTx, expectedEpoch: number, key: string) =>
      transactions.operation(tx, () =>
        resets.reset(tx, transactions.owner(tx), expectedEpoch, key, {
          dataTimelineId: transactions.timeline(tx),
          legacyReceipts: false,
        }),
      ),
    recoverReset: (tx: IsolatedWriteTx, expectedEpoch: number, key: string) =>
      transactions.operation(tx, () =>
        resets.recover(tx, transactions.owner(tx), expectedEpoch, key, {
          dataTimelineId: transactions.timeline(tx),
          legacyReceipts: false,
        }),
      ),
  });
}
