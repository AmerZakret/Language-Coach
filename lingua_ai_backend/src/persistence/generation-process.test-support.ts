import { randomUUID } from 'node:crypto';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { witnessConfig, IsolatedHighWater } from './isolated-high-water';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { fixturePassword, m4bAppIdentity } from './coordination-test-support';
import {
  coordinationError,
  IsolatedCoordinationError,
} from './isolated-coordination-contract';
interface Request {
  appName: string;
  authorityName: string;
  appDatabaseInstanceId: string;
  witnessName: string;
  witnessIdentity: string;
  checkpointId: string;
  action: 'recover' | 'claim' | 'applied' | 'stale';
}
const gate = () => new Promise<void>((r) => process.once('message', () => r()));
process.once('message', (r: Request) => {
  void run(r).catch((error: unknown) => {
    const e = coordinationError(error);
    process.send?.({
      event: 'ERROR',
      code: e instanceof IsolatedCoordinationError ? e.code : e.category,
      category: e.category,
    });
    process.disconnect();
  });
});
async function run(r: Request) {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    !/^lc_app_test_[a-f0-9]{32}$/.test(r.appName) ||
    !/^lc_authority_test_[a-f0-9]{32}$/.test(r.authorityName)
  )
    throw Error('FIXTURE_REQUIRED');
  const u = new URL('postgresql://app-postgres/' + r.appName);
  u.username = 'lc_app_operator';
  u.password = fixturePassword('operator');
  const a = new URL('postgresql://authority-postgres/' + r.authorityName);
  a.username = 'timeline_operator';
  a.password = fixturePassword('authority-operator');
  const w = new URL('postgresql://witness-postgres/' + r.witnessName);
  w.username = 'timeline_operator';
  w.password = fixturePassword('authority-operator');
  const witness = new IsolatedHighWater(
      witnessConfig(
        w.toString(),
        r.witnessIdentity,
        r.authorityName,
        r.checkpointId,
        'synthetic-m4e-generation-tests',
      ),
      'synthetic-m4e-generation-tests',
    ),
    authority = new IsolatedAuthority(
      isolatedAuthorityConfig(a.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
      'm4e-generation',
      witness,
    ),
    db = new ApplicationDatabase(
      applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_DATABASE_URL: u.toString(),
        APPLICATION_PG_ENVIRONMENT: m4bAppIdentity.environment,
        APPLICATION_PG_STORAGE_IDENTITY: m4bAppIdentity.storageIdentity,
        APPLICATION_PG_INSTANCE_ID: r.appDatabaseInstanceId,
      }),
    );
  let scoped: IsolatedAuthority | undefined;
  try {
    const c = new IsolatedGenerationCoordinator(
      authority,
      db,
      'synthetic-m4e-generation-tests',
    );
    if (r.action === 'recover') {
      process.send?.({ event: 'READY' });
      await gate();
      const d = await c.recoverPending();
      process.send?.({ event: 'RESULT', code: d.outcome });
    } else {
      const p = (await authority.sealPending())[0],
        t = await authority.recoveryStart(
          p.intentId,
          randomUUID(),
          randomUUID(),
        );
      scoped = authority.usingDelivery(t);
      const s = new IsolatedGenerationCoordinator(
        scoped,
        db,
        'synthetic-m4e-generation-tests',
      );
      if (r.action !== 'claim') await s.applySeal(p);
      if (r.action === 'stale') {
        await s.recordSeal(p, 2);
        await s.recordSeal(p, 3);
      }
      process.send?.({ event: 'PAUSED' });
      await gate();
      if (r.action === 'stale') {
        await s.completeSeal(p);
        process.send?.({ event: 'FINALIZED' });
      }
    }
  } finally {
    await scoped?.close();
    await authority.close();
    await db.close();
  }
  process.disconnect();
}
