import { randomBytes, randomUUID } from 'node:crypto';
import {
  closeFixtureResources,
  reportFixtureCleanup,
} from './fixture-databases.test-support';
import { createGenerationFixture } from './generation-test-support';
import { migrateInactiveRuntime } from './inactive-runtime-migrations';
import { migrateEffectsRuntime } from './effects-runtime-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedGenerationCoordinator } from './isolated-generation-coordinator';
import { IsolatedResumeCoordinator } from './isolated-resume-coordinator';
import { PrincipalAllocation } from './principal-allocation';
import { M4B_TIMELINE } from './coordination-test-support';
import { EffectJournal } from './effect-journal';
import { migrateEffectsAuthority } from './effects-authority-migrations';
import type { ObjectConfig } from '../community/object-storage';
import { captureClosePlan } from './isolated-coordination-contract';

export async function createEffectsFixture() {
  const f = await createGenerationFixture('isolated-wp2-only'),
    authorities: IsolatedAuthority[] = [];
  try {
    await f.appRoot.query(
      "UPDATE lc_app.lessons SET questions='[]'::jsonb WHERE lesson_id='fixture-en-one' AND questions IS NULL",
    );
    await migrateInactiveRuntime(
      f.appMigrator,
      f.appConfig('migrator'),
      'isolated-wp1-only',
    );
    await migrateEffectsRuntime(
      f.appMigrator,
      f.appConfig('migrator'),
      'isolated-wp2-only',
    );
    await migrateEffectsAuthority(
      f.authorityRoot,
      f.authorityConfig(),
      'isolated-wp2-only',
    );
    await f.appRoot.query(
      "INSERT INTO lc_app.wp2_storage_binding VALUES(true,'wp2-objects-a','synthetic-m4b','language-coach-wp2-a','wp2-object-store')",
    );
    const authority = (role: 'reader' | 'operator' = 'reader') => {
      const a = new IsolatedAuthority(
        f.authorityConfig(role),
        'synthetic-m4b-tests',
        'wp2-runtime',
        role === 'reader' ? f.readerWitness : f.witness,
      );
      authorities.push(a);
      return a;
    };
    const operator = authority('operator'),
      app = f.database('operator'),
      resume = new IsolatedResumeCoordinator(
        operator,
        app,
        'synthetic-m4c-resume-tests',
        'wp2-runtime',
      ),
      coordinator = new IsolatedGenerationCoordinator(
        operator,
        app,
        'synthetic-m4e-generation-tests',
        'wp2-runtime',
      );
    await coordinator.control(await resume.plan());
    const key = randomBytes(64).toString('hex');
    const allocator = () =>
      new PrincipalAllocation(
        f.database(),
        authority(),
        key,
        'isolated-wp2-only',
        { dataTimelineId: M4B_TIMELINE, generation: '1' },
        'wp2-runtime',
      );
    return {
      ...f,
      key,
      authority,
      operator,
      resume,
      coordinator,
      closePlan: async () => {
        const snapshot = await operator.snapshot();
        const control = await f.appRoot.query<{ control_version: string }>(
          'SELECT control_version FROM lc_app.application_timeline_control',
        );
        return captureClosePlan({
          ...f.source,
          intentId: randomUUID(),
          coordinatorId: randomUUID(),
          appEventId: randomUUID(),
          expectedRevision: snapshot.revision,
          expectedControlVersion: control.rows[0].control_version,
        });
      },
      allocator,
      journal: () =>
        new EffectJournal(f.database(), authority(), key, 'isolated-wp2-only'),
      dependencies: (objectStorage: ObjectConfig) => ({
        confirmation: 'isolated-wp2-only' as const,
        profile: 'wp2-runtime' as const,
        database: f.database(),
        metadata: f.database('reference', undefined, {
          APPLICATION_PG_POOL_MAX: '1',
        }),
        authority: authority(),
        key,
        dataTimelineId: M4B_TIMELINE,
        generation: '1',
        objectStorage,
      }),
      dispose: () =>
        reportFixtureCleanup(
          () =>
            closeFixtureResources(authorities.splice(0).map((a) => a.close())),
          f.dispose,
        ),
    };
  } catch (e) {
    await reportFixtureCleanup(
      () => closeFixtureResources(authorities.splice(0).map((a) => a.close())),
      f.dispose,
    );
    throw e;
  }
}
