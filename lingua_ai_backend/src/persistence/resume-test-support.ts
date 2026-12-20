import { randomUUID } from 'node:crypto';
import {
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';
import { createCoordinationFixture } from './coordination-test-support';
import { migrateIsolatedResume } from './resume-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { captureClosePlan } from './isolated-coordination-contract';
export async function createResumeFixture(storage?: 'isolated-wp2-only') {
  const f = await createCoordinationFixture(undefined, storage);
  const resources: IsolatedAuthority[] = [];
  try {
    const source = await f.plan();
    await f.coordinator.close(source);
    await f.disconnect();
    const appRoot = await f.appClient('admin'),
      authorityRoot = await f.authorityClient('admin'),
      appMigrator = await f.appClient('migrator');
    await migrateIsolatedResume(
      appMigrator,
      'application',
      f.appConfig('migrator'),
      'synthetic-m4c-resume-tests',
    );
    await migrateIsolatedResume(
      authorityRoot,
      'authority',
      f.authorityConfig(),
      'synthetic-m4c-resume-tests',
    );
    function authority(role: 'reader' | 'operator' = 'reader', port?: number) {
      const a = new IsolatedAuthority(
        f.authorityConfig(role, port),
        'synthetic-m4b-tests',
        'm4c-resume',
      );
      resources.push(a);
      return a;
    }
    const reader = authority(),
      operator = authority('operator'),
      repositories = createIsolatedWriteRepositories(
        f.database(),
        reader,
        'synthetic-m4b-tests',
        'm4c-resume',
      );
    const coordinator = new IsolatedCloseCoordinator(
      operator,
      f.database('operator'),
      'synthetic-m4b-tests',
      'm4c-resume',
    );
    const resume = new IsolatedResumeCoordinator(
      operator,
      f.database('operator'),
      'synthetic-m4c-resume-tests',
    );
    return {
      ...f,
      appRoot,
      authorityRoot,
      appMigrator,
      reader,
      operator,
      authority,
      repositories,
      coordinator,
      resume,
      source,
      disconnect: async () => {
        await closeFixtureResources(resources.splice(0).map((a) => a.close()));
        await f.disconnect();
      },
      dispose: () =>
        reportFixtureCleanup(
          () =>
            closeFixtureResources(resources.splice(0).map((a) => a.close())),
          f.dispose,
        ),
      plan: async () => {
        const s = await reader.snapshot();
        const c = await appRoot.query<{ control_version: string }>(
          'SELECT control_version FROM lc_app.application_timeline_control',
        );
        return captureClosePlan({
          ...source,
          intentId: randomUUID(),
          coordinatorId: randomUUID(),
          appEventId: randomUUID(),
          expectedRevision: s.revision,
          expectedControlVersion: c.rows[0].control_version,
        });
      },
    };
  } catch (error) {
    await reportFixtureCleanup(
      () => closeFixtureResources(resources.splice(0).map((a) => a.close())),
      f.dispose,
    );
    throw error;
  }
}
