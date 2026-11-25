import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureCommunityUploadServing } from './community/community-upload-serving';
import { safeConfigSummary } from './config/runtime-config';
import { TrafficLifecycle } from './operations/traffic-lifecycle.service';
import { HttpSecurity } from './security/http-security';
import { StructuredNestLogger, telemetry } from './operations/telemetry';
import { ReadinessService } from './operations/readiness.service';

async function bootstrap() {
  const useFresh = process.env.APPLICATION_PG_MODE === 'local-fresh';
  if (useFresh && process.env.NODE_ENV !== 'development')
    throw new Error('Local PostgreSQL requires the development runtime');
  // The production artifact includes only the Mongo application. Load the
  // fresh module exclusively when running a local development build.
  const fresh = useFresh
    ? (
        await import('./persistence/fresh-local.module.js')
      ).FreshLocalModule.configure(process.env)
    : undefined;
  const root = fresh?.bindings ?? (await import('./app.module.js')).AppModule;
  const app = await NestFactory.create<NestExpressApplication>(root, {
    bodyParser: false,
    logger: new StructuredNestLogger(),
  });
  const configService = app.get(ConfigService);
  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);
  const security = app.get(HttpSecurity);
  security.install(app);
  app.get(TrafficLifecycle).attach(app, () => process.exit(1));
  security.installBodyParsers(app);

  if (fresh) {
    if (!(await fresh.checkReady())) {
      await app.close();
      throw new Error('PostgreSQL database is unavailable');
    }
  } else configureCommunityUploadServing(app);

  const port = configService.getOrThrow<number>('PORT');
  telemetry.emit('application.configured', {
    ...safeConfigSummary(configService),
    rateLimitMode: 'per_process',
    readiness: app.get(ReadinessService).snapshot().status,
  });
  await app.listen(port, fresh ? '127.0.0.1' : '0.0.0.0');
  telemetry.emit('application.started', {
    port,
    readiness: app.get(ReadinessService).snapshot().status,
  });
}
bootstrap().catch(() => {
  telemetry.error('application.startup_failed', {
    failureCategory: 'configuration_or_dependency',
  });
  process.exit(1);
});
