// IPC-only disposable worker; never a normal launcher, no dotenv or ambient URL.
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig, type ApplicationIdentity } from './pg-config';
import { isolatedAuthorityConfig } from './coordination-migrations';
import {
  witnessConfig,
  IsolatedHighWater,
  type WitnessConfig,
} from './isolated-high-water';
import { IsolatedAuthority } from './isolated-authority';
import { createInactiveRuntime } from './inactive-runtime';
import { PrincipalAllocation } from './principal-allocation';
import { HttpException } from '@nestjs/common';

interface Input {
  mode: 'serve' | 'allocate';
  applicationUri: string;
  metadataUri: string;
  identity: ApplicationIdentity;
  authorityUri: string;
  witness: WitnessConfig;
  key: string;
  dataTimelineId: string;
  generation: string;
  kind?: 'register' | 'guest';
  body?: { name: string; email: string; password: string };
  operation?: string;
  secret?: string;
}
process.once('message', (input: Input) => {
  void (async () => {
    const database = (uri: string, metadata = false) =>
      new ApplicationDatabase(
        applicationPgConfig({
          APPLICATION_PG_MODE: 'foundation-test',
          APPLICATION_PG_DISPOSABLE: 'true',
          APPLICATION_DATABASE_URL: uri,
          APPLICATION_PG_ENVIRONMENT: input.identity.environment,
          APPLICATION_PG_STORAGE_IDENTITY: input.identity.storageIdentity,
          APPLICATION_PG_INSTANCE_ID: input.identity.databaseInstanceId,
          APPLICATION_PG_POOL_MAX: metadata ? '1' : '2',
        }),
        (event) =>
          process.send?.({ event: 'DIAGNOSTIC', category: event.category }),
      );
    const w = input.witness;
    const authority = new IsolatedAuthority(
      isolatedAuthorityConfig(input.authorityUri, 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
      'wp1-runtime',
      new IsolatedHighWater(
        witnessConfig(
          w.connectionString,
          w.identity,
          w.authorityDatabase,
          w.minimumCheckpointId,
          'synthetic-m4e-generation-tests',
        ),
        'synthetic-m4e-generation-tests',
      ),
    );
    const db = database(input.applicationUri);
    if (input.mode === 'allocate') {
      try {
        const allocation = new PrincipalAllocation(
          db,
          authority,
          input.key,
          'isolated-wp1-only',
          {
            dataTimelineId: input.dataTimelineId,
            generation: input.generation,
          },
        );
        const result =
          input.kind === 'guest'
            ? await allocation.guest(input.operation, input.secret)
            : await allocation.register(
                input.body!,
                input.operation,
                input.secret,
              );
        process.send?.({ event: 'ALLOCATED', id: result.user.id });
      } finally {
        await db.close();
        await authority.close();
      }
      process.disconnect();
      return;
    }
    if (input.mode !== 'serve') throw Error('WORKER_MODE_REFUSED');
    const runtime = await createInactiveRuntime({
      confirmation: 'isolated-wp1-only',
      database: db,
      metadata: database(input.metadataUri, true),
      authority,
      key: input.key,
      dataTimelineId: input.dataTimelineId,
      generation: input.generation,
    });
    await runtime.app.listen(0, '127.0.0.1');
    const address = runtime.app.getHttpServer().address() as { port: number };
    process.send?.({ event: 'LISTENING', port: address.port });
    const stop = async () => {
      await runtime.app.close();
      process.send?.({ event: 'CLOSED' });
      process.disconnect();
    };
    process.once('SIGTERM', () => {
      void stop();
    });
    process.once('message', (message) => {
      if (message === 'stop') void stop();
    });
  })().catch((error: unknown) => {
    const e = error as { category?: string; code?: string };
    process.send?.(
      {
        event: 'ERROR',
        category:
          e.category ??
          (error instanceof HttpException
            ? 'HTTP_' + error.getStatus()
            : 'WORKER_FAILED'),
        code: e.code,
      },
      () => process.disconnect(),
    );
    process.exitCode = 1;
  });
});
