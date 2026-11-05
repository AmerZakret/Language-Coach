import type { ApplicationDatabase } from './application-database';
import { PgLessonsRepository } from './lessons.repository';
import { disposableRepositoryScope } from './repository-scope';
import { PgUsersRepository } from './users.repository';

// Explicit composition for disposable tests only. Deliberately no Nest module,
// provider token, feature flag, startup hook or import from business services.
export function createDisposableUsersLessons(
  database: ApplicationDatabase,
  confirmation?: 'synthetic-users-lessons-tests',
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  return Object.freeze({
    transactions,
    users: new PgUsersRepository(scope),
    lessons: new PgLessonsRepository(scope),
  });
}
