import { migrateApplication } from '../src/persistence/application-migrations';
import { applicationPgConfig } from '../src/persistence/pg-config';
import { pgError } from '../src/persistence/pg-errors';

async function initialize() {
  const ids = await migrateApplication(applicationPgConfig(), {
    action: 'initialize-local-fresh-schema',
    reference: 'local-fresh-install',
    emptyTargetApproved: true,
    closedAndIsolated: true,
  });
  console.info(
    ids.length
      ? 'Fresh local PostgreSQL schema initialized.'
      : 'Fresh local PostgreSQL schema already verified.',
  );
}

initialize().catch((error: unknown) => {
  console.error(pgError(error).message);
  process.exitCode = 1;
});
