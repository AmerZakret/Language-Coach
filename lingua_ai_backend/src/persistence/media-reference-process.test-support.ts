// Disposable process fixture only; no external authority/storage endpoint.
import { applicationPgConfig } from './pg-config';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority } from './isolated-authority';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { fixturePassword, M4B_TIMELINE } from './coordination-test-support';
import { SyntheticUploadFiles } from './guarded-upload.test-support';
import {
  SyntheticMediaReferenceCoordinator,
  type AttachReference,
  type ExcludeReferences,
  type ReferencePhase,
} from './media-reference-coordinator.test-support';

interface Input {
  appName: string;
  authorityName: string;
  instance: string;
  root: string;
  key: string;
  bearer: string;
  action: 'attach' | 'exclude';
  request: AttachReference | ExcludeReferences;
  pause?: ReferencePhase;
  exclusion?: 'synthetic-m6e-sql-exclusion-only';
}
process.once('message', (input: Input) => {
  void (async () => {
    if (
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      !/^lc_app_test_[a-f0-9]{32}$/.test(input.appName) ||
      !/^lc_authority_test_[a-f0-9]{32}$/.test(input.authorityName)
    )
      throw Error('DISPOSABLE_REQUIRED');
    const appUrl = new URL('postgresql://app-postgres/' + input.appName);
    appUrl.username = 'lc_app_runtime';
    appUrl.password = fixturePassword('runtime');
    const authUrl = new URL(
      'postgresql://authority-postgres/' + input.authorityName,
    );
    authUrl.username = 'timeline_operator';
    authUrl.password = fixturePassword('authority-operator');
    const readerUrl = new URL(authUrl);
    readerUrl.username = 'timeline_reader';
    readerUrl.password = fixturePassword('authority-reader');
    const app = new ApplicationDatabase(
      applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_PG_ENVIRONMENT: 'synthetic-m3a',
        APPLICATION_PG_STORAGE_IDENTITY: 'synthetic-m3a-app',
        APPLICATION_PG_INSTANCE_ID: input.instance,
        APPLICATION_DATABASE_URL: appUrl.toString(),
      }),
    );
    const observer = new IsolatedAuthority(
      isolatedAuthorityConfig(authUrl.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
    );
    const refs = new SyntheticMediaReferenceCoordinator(
      app,
      observer,
      isolatedAuthorityConfig(readerUrl.toString(), 'synthetic-m4b-tests'),
      new SyntheticUploadFiles(input.root),
      input.key,
      { timeline: M4B_TIMELINE, generation: '1' },
      input.exclusion ?? 'synthetic-m6c-reference-only',
    );
    try {
      process.send?.({ event: 'READY' });
      await new Promise<void>((r) => process.once('message', () => r()));
      const phase = async (p: ReferencePhase) => {
        if (p === input.pause) {
          process.send?.({ event: 'PHASE', phase: p });
          await new Promise<void>((r) => process.once('message', () => r()));
        }
      };
      const result =
        input.action === 'attach'
          ? await refs.attach(
              input.bearer,
              input.request as AttachReference,
              phase,
            )
          : await refs.exclude(input.bearer, input.request, phase);
      process.send?.({ event: 'RESULT', result });
    } catch (e: unknown) {
      process.send?.({
        event: 'ERROR',
        code:
          e && typeof e === 'object' && 'code' in e
            ? String(e.code)
            : 'REFERENCE_WORKER_FAILED',
      });
      process.exitCode = 1;
    } finally {
      await refs.close();
      await observer.close();
      await app.close();
      process.disconnect();
    }
  })().catch((e: unknown) => {
    process.send?.({
      event: 'ERROR',
      code:
        e && typeof e === 'object' && 'code' in e
          ? String(e.code)
          : 'REFERENCE_WORKER_FAILED',
    });
    process.disconnect();
    process.exitCode = 1;
  });
});
