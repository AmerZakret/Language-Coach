import { applicationPgConfig } from './pg-config';
import { ApplicationDatabase } from './application-database';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import type { ResumePlan } from './resume-contract';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { fixturePassword, m4bAppIdentity } from './coordination-test-support';
import { coordinationError } from './isolated-coordination-contract';

interface Request {
  appName: string;
  authorityName: string;
  appDatabaseInstanceId: string;
  action: 'writer' | 'late-writer' | 'crash-phase';
  owner: string;
  name?: string;
  phase?: string;
  plan?: ResumePlan;
}
process.once('message', (request: Request) => {
  void run(request).catch((error: unknown) => {
    const safe = coordinationError(error);
    process.send?.({
      event: 'ERROR',
      category: safe.category,
      code: 'code' in safe ? safe.code : undefined,
    });
    process.disconnect();
  });
});
async function run(request: Request) {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    !/^lc_app_test_[0-9a-f]{32}$/.test(request.appName) ||
    !/^lc_authority_test_[0-9a-f]{32}$/.test(request.authorityName)
  )
    throw Error('FIXTURE_REQUIRED');
  const role = request.action !== 'crash-phase' ? 'runtime' : 'operator';
  const appUri = new URL('postgresql://app-postgres/' + request.appName);
  appUri.username = 'lc_app_' + role;
  appUri.password = fixturePassword(role);
  const cfg = applicationPgConfig({
    APPLICATION_PG_MODE: 'foundation-test',
    APPLICATION_PG_DISPOSABLE: 'true',
    APPLICATION_DATABASE_URL: appUri.toString(),
    APPLICATION_PG_ENVIRONMENT: m4bAppIdentity.environment,
    APPLICATION_PG_STORAGE_IDENTITY: m4bAppIdentity.storageIdentity,
    APPLICATION_PG_INSTANCE_ID: request.appDatabaseInstanceId,
    APPLICATION_PG_LOCK_MS: '5000',
  });
  const authUri = new URL(
    'postgresql://authority-postgres/' + request.authorityName,
  );
  const aRole = request.action !== 'crash-phase' ? 'reader' : 'operator';
  authUri.username = 'timeline_' + aRole;
  authUri.password = fixturePassword('authority-' + aRole);
  const authority = new IsolatedAuthority(
      isolatedAuthorityConfig(authUri.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
      'm4c-resume',
    ),
    db = new ApplicationDatabase(cfg);
  try {
    if (request.action !== 'crash-phase') {
      const r = createIsolatedWriteRepositories(
          db,
          authority,
          'synthetic-m4b-tests',
          'm4c-resume',
        ),
        admission = await r.transactions.admit(request.owner);
      if (request.action === 'late-writer') {
        process.send?.({ event: 'ADMITTED' });
        await new Promise<void>((resolve) =>
          process.once('message', () => resolve()),
        );
      }
      await r.transactions.run(admission, async (tx) => {
        await r.profile(tx, { name: request.name ?? 'worker' });
        if (request.action === 'writer') {
          process.send?.({ event: 'HELD' });
          await new Promise<void>((resolve) =>
            process.once('message', () => resolve()),
          );
        }
      });
      process.send?.({ event: 'COMMITTED' });
    } else {
      const c = new IsolatedResumeCoordinator(
          authority,
          db,
          'synthetic-m4c-resume-tests',
        ),
        plan = request.plan!;
      if (request.phase !== 'BEFORE_BEGIN') await c.begin(plan);
      if (!['BEFORE_BEGIN', 'PREPARED'].includes(request.phase!))
        await c.apply(plan);
      if (['APP_COMMITTED', 'VERIFIED', 'COMPLETE'].includes(request.phase!))
        await c.record(plan, 2);
      if (['VERIFIED', 'COMPLETE'].includes(request.phase!))
        await c.record(plan, 3);
      if (request.phase === 'COMPLETE') await c.complete(plan);
      process.send?.({ event: 'PHASE_PERSISTED' });
      await new Promise<void>((resolve) =>
        process.once('message', () => resolve()),
      );
    }
  } finally {
    await db.close();
    await authority.close();
  }
  process.disconnect();
}
