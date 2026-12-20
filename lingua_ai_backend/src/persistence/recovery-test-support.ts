import { randomUUID } from 'node:crypto';
import {
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';
import { createResumeFixture } from './resume-test-support';
import { migrateIsolatedRecovery } from './recovery-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedCloseCoordinator } from './isolated-close-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { IsolatedRecoveryOrchestrator } from './isolated-recovery-orchestrator';
import { IsolatedImportAssessment } from './isolated-import-assessment';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import { captureClosePlan } from './isolated-coordination-contract';
export async function createRecoveryFixture(storage?: 'isolated-wp2-only') {
  const f = await createResumeFixture(storage),
    resources: IsolatedAuthority[] = [];
  try {
    await f.disconnect();
    const appRoot = await f.appClient('admin'),
      authorityRoot = await f.authorityClient('admin');
    await migrateIsolatedRecovery(
      authorityRoot,
      f.authorityConfig(),
      'synthetic-m4d-recovery-tests',
    );
    function authority(role: 'reader' | 'operator' = 'reader', port?: number) {
      const a = new IsolatedAuthority(
        f.authorityConfig(role, port),
        'synthetic-m4b-tests',
        'm4d-recovery',
      );
      resources.push(a);
      return a;
    }
    const reader = authority(),
      operator = authority('operator'),
      app = f.database('operator');
    const coordinator = new IsolatedCloseCoordinator(
        operator,
        app,
        'synthetic-m4b-tests',
        'm4d-recovery',
      ),
      resume = new IsolatedResumeCoordinator(
        operator,
        app,
        'synthetic-m4c-resume-tests',
      );
    return {
      ...f,
      appRoot,
      authorityRoot,
      reader,
      operator,
      authority,
      coordinator,
      resume,
      application: app,
      repositories: createIsolatedWriteRepositories(
        f.database(),
        reader,
        'synthetic-m4b-tests',
        'm4d-recovery',
      ),
      recovery: new IsolatedRecoveryOrchestrator(
        operator,
        app,
        'synthetic-m4d-recovery-tests',
      ),
      assessment: new IsolatedImportAssessment(
        operator,
        app,
        'synthetic-m4d-recovery-tests',
      ),
      plan: async () => {
        const s = await reader.snapshot(),
          c = await appRoot.query<{ control_version: string }>(
            'SELECT control_version FROM lc_app.application_timeline_control',
          );
        return captureClosePlan({
          ...f.source,
          intentId: randomUUID(),
          coordinatorId: randomUUID(),
          appEventId: randomUUID(),
          expectedRevision: s.revision,
          expectedControlVersion: c.rows[0].control_version,
        });
      },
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
    };
  } catch (error) {
    await reportFixtureCleanup(
      () => closeFixtureResources(resources.splice(0).map((a) => a.close())),
      f.dispose,
    );
    throw error;
  }
}
