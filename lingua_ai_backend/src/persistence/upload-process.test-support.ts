// Separate disposable worker. Only synthetic database names and fixture credentials.
import { Client } from 'pg';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { fixturePassword, M4B_TIMELINE } from './coordination-test-support';
import {
  GuardedSyntheticUpload,
  SyntheticUploadFiles,
  type UploadIdentity,
} from './guarded-upload.test-support';

interface Input {
  appName: string;
  authorityName: string;
  instance: string;
  root: string;
  token: string;
  key: string;
  identity: UploadIdentity;
  pause: 'permit-committed' | 'intent-committed' | 'bytes-written';
}
process.once('message', (input: Input) => {
  void (async () => {
    if (
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      !/^lc_app_test_[a-f0-9]{32}$/.test(input.appName) ||
      !/^lc_authority_test_[a-f0-9]{32}$/.test(input.authorityName)
    )
      throw Error('SYNTHETIC_ONLY');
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
    const authority = new IsolatedAuthority(
      isolatedAuthorityConfig(authUrl.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
    );
    const actuator = new GuardedSyntheticUpload(
      {
        app,
        authority,
        connect: async () => {
          const c = new Client({
            connectionString: readerUrl.toString(),
            connectionTimeoutMillis: 2000,
            statement_timeout: 5000,
          });
          c.on('error', () => undefined);
          await c.connect();
          return c;
        },
      },
      new SyntheticUploadFiles(input.root),
      input.key,
      { timeline: M4B_TIMELINE, generation: '1' },
      'synthetic-m6b-upload-only',
    );
    try {
      const result = await actuator.upload(
        input.token,
        input.identity,
        Buffer.from('synthetic-upload-bytes'),
        async (phase) => {
          if (phase === input.pause) {
            process.send?.({ event: 'PHASE', phase });
            await new Promise<void>(() => undefined);
          }
        },
      );
      process.send?.({ event: 'RESULT', result });
    } finally {
      await app.close();
      await authority.close();
      process.disconnect();
    }
  })().catch(() => {
    process.send?.({ event: 'ERROR' });
    process.disconnect();
    process.exitCode = 1;
  });
});
