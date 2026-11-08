import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { IsolatedMediaRecovery } from './isolated-media-recovery';
import { fixturePassword } from './coordination-test-support';
import type { SyntheticVersionObservation } from './media-recovery-contract';

interface Input {
  appName: string;
  authorityName: string;
  instance: string;
  id: string;
  observation: SyntheticVersionObservation;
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
    const authority = new IsolatedAuthority(
      isolatedAuthorityConfig(authUrl.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
    );
    try {
      const recovery = new IsolatedMediaRecovery(
        authority,
        app,
        'synthetic-m4g-media-tests',
      );
      process.send?.({ event: 'READY' });
      await new Promise<void>((resolve) =>
        process.once('message', () => resolve()),
      );
      const result = await recovery.inspect(input.id, input.observation);
      process.send?.({ event: 'RESULT', code: result.status });
    } finally {
      await app.close();
      await authority.close();
      process.disconnect();
    }
  })().catch(() => {
    process.send?.({ event: 'ERROR', code: 'MEDIA_WORKER_FAILED' });
    process.disconnect();
    process.exitCode = 1;
  });
});
