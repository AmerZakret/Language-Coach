import { createGenerationFixture } from './generation-test-support';
import {
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';
import { migrateInactiveRuntime } from './inactive-runtime-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { M4B_TIMELINE } from './coordination-test-support';
import { randomBytes } from 'node:crypto';

export async function createInactiveFixture() {
  const f = await createGenerationFixture();
  const authorities: IsolatedAuthority[] = [];
  try {
    // The older coordination seed omits nullable-field metadata. This new
    // read-capable fixture explicitly supplies an empty synthetic question list.
    await f.appRoot.query(
      "UPDATE lc_app.lessons SET questions='[]'::jsonb WHERE lesson_id='fixture-en-one' AND questions IS NULL",
    );
    await migrateInactiveRuntime(
      f.appMigrator,
      f.appConfig('migrator'),
      'isolated-wp1-only',
    );
    const authority = (role: 'reader' | 'operator' = 'reader') => {
      const a = new IsolatedAuthority(
        f.authorityConfig(role),
        'synthetic-m4b-tests',
        'wp1-runtime',
        role === 'reader' ? f.readerWitness : f.witness,
      );
      authorities.push(a);
      return a;
    };
    const operator = authority('operator'),
      application = f.database('operator');
    const coordinator = new IsolatedGenerationCoordinator(
      operator,
      application,
      'synthetic-m4e-generation-tests',
      'wp1-runtime',
    );
    const resume = new IsolatedResumeCoordinator(
      operator,
      application,
      'synthetic-m4c-resume-tests',
      'wp1-runtime',
    );
    await coordinator.control(await resume.plan());
    const key = randomBytes(64).toString('hex');
    return {
      ...f,
      coordinator,
      resume,
      operator,
      authority,
      key,
      dependencies: () => ({
        confirmation: 'isolated-wp1-only' as const,
        database: f.database(),
        metadata: f.database('reference', undefined, {
          APPLICATION_PG_POOL_MAX: '1',
        }),
        authority: authority(),
        key,
        dataTimelineId: M4B_TIMELINE,
        generation: '1',
      }),
      workerInput: (port?: number) => ({
        applicationUri: f.appConfig('runtime', port).connectionString!,
        metadataUri: f.appConfig('reference').connectionString!,
        identity: f.appIdentity,
        authorityUri: f.authorityConfig().connectionString,
        witness: {
          ...f.w.config(),
          connectionString: f.w.config().connectionString,
        },
        key,
        dataTimelineId: M4B_TIMELINE,
        generation: '1',
      }),
      dispose: () =>
        reportFixtureCleanup(
          () =>
            closeFixtureResources(authorities.splice(0).map((a) => a.close())),
          f.dispose,
        ),
    };
  } catch (error) {
    await reportFixtureCleanup(
      () => closeFixtureResources(authorities.splice(0).map((a) => a.close())),
      f.dispose,
    );
    throw error;
  }
}
