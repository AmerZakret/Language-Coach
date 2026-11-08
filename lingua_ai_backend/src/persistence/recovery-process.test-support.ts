import { randomUUID } from 'node:crypto';
import { applicationPgConfig } from './pg-config';
import { ApplicationDatabase } from './application-database';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedRecoveryOrchestrator } from './isolated-recovery-orchestrator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { fixturePassword, m4bAppIdentity } from './coordination-test-support';
import {
  coordinationError,
  IsolatedCoordinationError,
} from './isolated-coordination-contract';
interface Request {
  appName: string;
  authorityName: string;
  appDatabaseInstanceId: string;
  action: 'recover' | 'claim' | 'stale';
}
process.once('message', (r: Request) => {
  void run(r).catch((error: unknown) => {
    const e = coordinationError(error);
    process.send?.({
      event: 'ERROR',
      category: e.category,
      code: e instanceof IsolatedCoordinationError ? e.code : e.category,
    });
    process.disconnect();
  });
});
const gate = () =>
  new Promise<void>((resolve) => process.once('message', () => resolve()));
async function run(r: Request) {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    !/^lc_app_test_[a-f0-9]{32}$/.test(r.appName) ||
    !/^lc_authority_test_[a-f0-9]{32}$/.test(r.authorityName)
  )
    throw Error('FIXTURE_REQUIRED');
  const app = new URL('postgresql://app-postgres/' + r.appName);
  app.username = 'lc_app_operator';
  app.password = fixturePassword('operator');
  const auth = new URL('postgresql://authority-postgres/' + r.authorityName);
  auth.username = 'timeline_operator';
  auth.password = fixturePassword('authority-operator');
  const database = new ApplicationDatabase(
    applicationPgConfig({
      APPLICATION_PG_MODE: 'foundation-test',
      APPLICATION_PG_DISPOSABLE: 'true',
      APPLICATION_DATABASE_URL: app.toString(),
      APPLICATION_PG_ENVIRONMENT: m4bAppIdentity.environment,
      APPLICATION_PG_STORAGE_IDENTITY: m4bAppIdentity.storageIdentity,
      APPLICATION_PG_INSTANCE_ID: r.appDatabaseInstanceId,
    }),
  );
  const authority = new IsolatedAuthority(
    isolatedAuthorityConfig(auth.toString(), 'synthetic-m4b-tests'),
    'synthetic-m4b-tests',
    'm4d-recovery',
  );
  let scoped: IsolatedAuthority | undefined;
  try {
    if (r.action === 'recover') {
      process.send?.({ event: 'READY' });
      await gate();
      const result = await new IsolatedRecoveryOrchestrator(
        authority,
        database,
        'synthetic-m4d-recovery-tests',
      ).runPending();
      process.send?.({ event: 'RESULT', code: result.outcome });
    } else {
      const pending = (await authority.recoveryRead())[0],
        p = pending.plan,
        t = await authority.recoveryStart(
          p.intentId,
          randomUUID(),
          randomUUID(),
        );
      scoped = authority.usingDelivery(t);
      if (r.action === 'claim') {
        process.send?.({ event: 'CLAIMED' });
        await gate();
      } else {
        if (p.kind === 'CLOSE') {
          const c = new IsolatedCloseCoordinator(
            scoped,
            database,
            'synthetic-m4b-tests',
            'm4d-recovery',
          );
          await c.apply(p);
          await c.record(p, 2);
          await c.record(p, 3);
          process.send?.({ event: 'VERIFIED' });
          await gate();
          await c.complete(p);
        } else {
          const c = new IsolatedResumeCoordinator(
            scoped,
            database,
            'synthetic-m4c-resume-tests',
          );
          await c.apply(p);
          await c.record(p, 2);
          await c.record(p, 3);
          process.send?.({ event: 'VERIFIED' });
          await gate();
          await c.complete(p);
        }
        process.send?.({ event: 'FINALIZED' });
      }
    }
  } finally {
    await scoped?.close();
    await authority.close();
    await database.close();
  }
  process.disconnect();
}
