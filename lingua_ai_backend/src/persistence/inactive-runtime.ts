// Explicit disposable runtime; never imported by AppModule or normal bootstrap.
import 'reflect-metadata';
import {
  Global,
  Module,
  type DynamicModule,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { isDeepStrictEqual } from 'node:util';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority, isIsolatedAuthority } from './isolated-authority';
import { ApplicationPgError } from './pg-errors';
import { createInactiveContractProviders } from './inactive-contract-providers';
import { createIsolatedReadAdapters } from './isolated-read-adapters';
import { PrincipalAllocation } from './principal-allocation';
import { EffectJournal } from './effect-journal';
import { EffectsMedia } from './effects-media';
import {
  EffectsSpeech,
  type SpeechEffectConfiguration,
} from './effects-speech';
import {
  EffectsInference,
  type GeminiEffectConfiguration,
} from './effects-inference';
import type { ObjectConfig } from '../community/object-storage';
import { CommunityImageStorage } from '../community/community-image.storage';
import { CommunityObjectController } from '../community/community-object.controller';
import { SecurityModule } from '../security/security.module';
import { HttpSecurity } from '../security/http-security';
import { AbuseControls } from '../security/abuse-controls';
import { TrafficLifecycle } from '../operations/traffic-lifecycle.service';
import { ReadinessService } from '../operations/readiness.service';
import { TimelineWriteGate } from '../operations/timeline-gate';
import {
  MutationTimeline,
  ServerTimelineError,
  type MutationAdmission,
} from '../operations/mutation-timeline';
import {
  mutationProtocol,
  type TimelineHeaders,
} from '../compatibility/protocol-validation';
import { AuthController } from '../auth/auth.controller';
import { PRINCIPAL_AUTHENTICATOR } from '../auth/jwt-auth.guard';
import { UsersService } from '../users/users.service';
import { InactivePrincipalAuthenticator } from './inactive-runtime-auth';
import { inactiveJwtScope } from './inactive-runtime-contract';
import { UsersController } from '../users/users.controller';
import { ProgressController } from '../progress/progress.controller';
import { CommunityController } from '../community/community.controller';
import { LessonsController } from '../lessons/lessons.controller';
import { FlashcardsController } from '../flashcards/flashcards.controller';
import { AiCoachController } from '../ai-coach/ai-coach.controller';
import { PronunciationController } from '../pronunciation/pronunciation.controller';
import { AppController } from '../app.controller';
import { AppService } from '../app.service';
import { HealthController } from '../operations/health.controller';
import { dataProperties } from './domain-row-mapping';
import { IDENTITY_V4 } from './pg-config';
import { withVerifiedReadSnapshot } from './read-snapshot-broker';

export interface InactiveRuntimeDependencies {
  confirmation: 'isolated-wp1-only' | 'isolated-wp2-only';
  profile?: 'wp1-runtime' | 'wp2-runtime';
  objectStorage?: ObjectConfig;
  textInference?: GeminiEffectConfiguration;
  speechInference?: SpeechEffectConfiguration;
  database: ApplicationDatabase;
  metadata: ApplicationDatabase;
  authority: IsolatedAuthority;
  key: string;
  dataTimelineId: string;
  generation: string;
}
@Global()
@Module({})
class InactiveBindings {
  static bind(module: DynamicModule): DynamicModule {
    return { ...module, module: InactiveBindings, global: true };
  }
}
@Module({})
class InactiveApplication {}

/** Dependencies are owned and closed by this runtime after successful creation.
 * Construction never provisions/migrates/opens a store or reads dotenv.
 */
export async function createInactiveRuntime(
  input: InactiveRuntimeDependencies,
) {
  dataProperties(input, [
    'confirmation',
    'database',
    'metadata',
    'authority',
    'key',
    'dataTimelineId',
    'generation',
    'profile',
    'objectStorage',
    'textInference',
    'speechInference',
  ]);
  const cfg = Object.freeze({ ...input });
  const profile = cfg.profile ?? 'wp1-runtime';
  if (
    !['wp1-runtime', 'wp2-runtime'].includes(profile) ||
    cfg.confirmation !==
      (profile === 'wp2-runtime' ? 'isolated-wp2-only' : 'isolated-wp1-only') ||
    (profile === 'wp1-runtime' &&
      (cfg.objectStorage !== undefined ||
        cfg.textInference !== undefined ||
        cfg.speechInference !== undefined)) ||
    (profile === 'wp2-runtime' && cfg.objectStorage === undefined) ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.NODE_ENV === 'production' ||
    !(cfg.database instanceof ApplicationDatabase) ||
    !(cfg.metadata instanceof ApplicationDatabase) ||
    !isIsolatedAuthority(cfg.authority, profile, 'timeline_reader') ||
    Object.getPrototypeOf(cfg.database) !== ApplicationDatabase.prototype ||
    Object.getPrototypeOf(cfg.metadata) !== ApplicationDatabase.prototype ||
    cfg.database.config.role !== 'lc_app_runtime' ||
    cfg.metadata.config.role !== 'lc_app_reference' ||
    cfg.metadata.config.max !== 1 ||
    !cfg.database.config.enabled ||
    !cfg.metadata.config.enabled ||
    cfg.database.config.database !== cfg.metadata.config.database ||
    !isDeepStrictEqual(
      cfg.database.config.identity,
      cfg.metadata.config.identity,
    ) ||
    typeof cfg.key !== 'string' ||
    cfg.key.length < 48 ||
    cfg.key.length > 256 ||
    !IDENTITY_V4.test(cfg.dataTimelineId) ||
    !/^[1-9][0-9]{0,15}$/.test(cfg.generation)
  )
    throw new ApplicationPgError('DISABLED');
  const pin = {
    confirmation: 'synthetic-m4h-tests' as const,
    dataTimelineId: cfg.dataTimelineId,
    generation: cfg.generation,
  };
  const allocation = new PrincipalAllocation(
    cfg.database,
    cfg.authority,
    cfg.key,
    cfg.confirmation,
    { dataTimelineId: cfg.dataTimelineId, generation: cfg.generation },
    profile,
  );
  const media =
    profile === 'wp2-runtime'
      ? new EffectsMedia(
          new EffectJournal(
            cfg.database,
            cfg.authority,
            cfg.key,
            'isolated-wp2-only',
          ),
          cfg.objectStorage!,
          'isolated-wp2-only',
        )
      : undefined;
  const realInference =
    cfg.textInference && media
      ? new EffectsInference(
          media.journal,
          cfg.textInference,
          'isolated-wp2-only',
        )
      : undefined;
  let composition: ReturnType<typeof createInactiveContractProviders>;
  let realSpeech: EffectsSpeech | undefined;
  try {
    realSpeech =
      cfg.speechInference && media
        ? new EffectsSpeech(
            media.journal,
            cfg.speechInference,
            'isolated-wp2-only',
          )
        : undefined;
    composition = createInactiveContractProviders(
      cfg.database,
      cfg.authority,
      cfg.key,
      pin,
      profile,
      cfg.metadata,
      undefined,
      allocation,
      media,
      realInference,
      realSpeech,
    );
  } catch (error) {
    realInference?.close();
    realSpeech?.close();
    throw error;
  }
  const reads = createIsolatedReadAdapters(
    cfg.database,
    cfg.authority,
    cfg.key,
    pin,
    profile,
    cfg.metadata,
  );
  let stopped = false,
    checkedAt = 0,
    healthy = false,
    storageHealthy = false,
    speechHealthy = false;
  let flight: Promise<void> | undefined;
  const recheckMs = 5000;
  const assertCurrent = async (recoveryBootstrap = false) => {
    if (stopped) throw new ApplicationPgError('SHUTDOWN');
    const s = await cfg.authority.snapshot();
    if (
      s.timeline_id !== cfg.dataTimelineId ||
      s.generation !== cfg.generation ||
      s.mode !== 'OPEN' ||
      s.pending_intent_count !== '0' ||
      (s.orphan_effect_count !== '0' &&
        !(recoveryBootstrap && profile === 'wp2-runtime')) ||
      s.application_storage_identity !==
        cfg.database.config.identity!.storageIdentity ||
      s.application_database_instance_id !==
        cfg.database.config.identity!.databaseInstanceId
    )
      throw new ApplicationPgError('IDENTITY');
    // Observation owns only the reserved metadata connection. Actual business
    // reads import a verified snapshot; commands independently acquire WriteTx.
    await withVerifiedReadSnapshot(cfg.metadata, cfg.database, s, profile, () =>
      Promise.resolve(),
    );
    if (!isDeepStrictEqual(s, await cfg.authority.snapshot()))
      throw new ApplicationPgError('IDENTITY');
    if (stopped) throw new ApplicationPgError('SHUTDOWN');
  };
  const discovery: Pick<TimelineWriteGate, 'discovery'> = {
    discovery: async () => {
      try {
        const s = await cfg.authority.snapshot();
        if (
          stopped ||
          s.timeline_id !== cfg.dataTimelineId ||
          s.generation !== cfg.generation
        )
          return { dataTimelineId: null, timelineWriteState: 'UNAVAILABLE' };
        if (s.mode !== 'OPEN')
          return {
            dataTimelineId: s.timeline_id,
            timelineWriteState: 'CLOSED',
          };
        await assertCurrent();
        return { dataTimelineId: s.timeline_id, timelineWriteState: 'OPEN' };
      } catch {
        return { dataTimelineId: null, timelineWriteState: 'UNAVAILABLE' };
      }
    },
  };
  const protocol: Pick<MutationTimeline, 'admit' | 'run'> = {
    admit: async (
      headers: TimelineHeaders = {},
    ): Promise<MutationAdmission> => {
      const version = mutationProtocol(
        headers,
        'ENFORCE_MUTATIONS',
        'inactive-wp1',
      );
      if (headers['x-data-timeline'] === undefined)
        throw new ServerTimelineError('SERVER_TIMELINE_REQUIRED');
      if (headers['x-data-timeline'] !== cfg.dataTimelineId)
        throw new ServerTimelineError('SERVER_TIMELINE_CHANGED');
      try {
        await assertCurrent();
      } catch (error) {
        if (
          profile === 'wp2-runtime' &&
          (await composition.recoveryAdmission().catch(() => undefined))
        )
          return Object.freeze({
            dataTimelineId: cfg.dataTimelineId,
            protocol: version,
            legacyReceipts: false,
          });
        cfg.database.emit({
          event: 'transaction_failure',
          category:
            error instanceof ApplicationPgError ? error.category : 'DATABASE',
        });
        throw new ServerTimelineError('BACKEND_NOT_READY');
      }
      return Object.freeze({
        dataTimelineId: cfg.dataTimelineId,
        protocol: version,
        legacyReceipts: false,
      });
    },
    // Dispatchers retain their own request lifetime and fresh WriteTx admission;
    // this protocol context is not an SQL/owner capability and invokes no Mongo callback.
    run: <T>(_admission: MutationAdmission, work: () => T): T => work(),
  };
  const refresh = () =>
    (flight ??= assertCurrent()
      .then(
        async () => {
          healthy = false;
          storageHealthy = false;
          speechHealthy = false;
          if (media)
            try {
              await media.verifyConfiguration(cfg.metadata);
              await media.checkAvailability();
              storageHealthy = true;
            } catch {
              storageHealthy = false;
            }
          if (realSpeech)
            try {
              await realSpeech.checkAvailability();
              speechHealthy = true;
            } catch {
              speechHealthy = false;
            }
          // Provider probes run outside SQL transactions. CLOSE, a generation
          // change or shutdown may complete while a probe is in flight. Never
          // publish its earlier admission as a newly healthy runtime.
          try {
            await assertCurrent();
            healthy = !stopped;
          } catch {
            healthy = false;
            storageHealthy = false;
            speechHealthy = false;
          }
          checkedAt = Date.now();
        },
        () => {
          healthy = false;
          storageHealthy = false;
          speechHealthy = false;
          checkedAt = Date.now();
        },
      )
      .finally(() => {
        flight = undefined;
      }));
  const readiness = {
    snapshot: () => ({
      // Real storage/inference are required capabilities still missing in WP1.
      status:
        !stopped &&
        healthy &&
        storageHealthy &&
        speechHealthy &&
        realInference &&
        Date.now() - checkedAt < recheckMs + 1000
          ? ('ready' as const)
          : ('not_ready' as const),
      checks: {
        database:
          !stopped && healthy && Date.now() - checkedAt < recheckMs + 1000
            ? 'ok'
            : 'failed',
        timeline:
          !stopped && healthy && Date.now() - checkedAt < recheckMs + 1000
            ? 'ok'
            : 'failed',
        uploads: media
          ? !stopped &&
            storageHealthy &&
            Date.now() - checkedAt < recheckMs + 1000
            ? 'ok'
            : 'failed'
          : 'pending',
        inference:
          realSpeech && realInference
            ? !stopped &&
              speechHealthy &&
              Date.now() - checkedAt < recheckMs + 1000
              ? 'ok'
              : 'failed'
            : 'pending',
      },
    }),
    stop: () => {
      stopped = true;
      healthy = false;
      clearInterval(timer);
    },
    timelineGate: { assertWritesPermitted: () => assertCurrent() },
  };
  const configValues: Readonly<Record<string | symbol, unknown>> =
    Object.freeze({
      NODE_ENV: 'test',
      JWT_SECRET: cfg.key,
      TRUST_PROXY: 'false',
      CORS_ORIGINS: 'https://inactive.example.invalid',
      CLIENT_PROTOCOL_POLICY: 'ENFORCE_MUTATIONS',
      RELEASE_BUILD_ID: 'inactive-wp1',
      SHUTDOWN_GRACE_MS: 2000,
    });
  // Only this immutable port is exposed. Nest ConfigService's ambient process
  // fallback must not connect disposable composition to unrelated configuration.
  const config: Pick<ConfigService, 'get'> = Object.freeze({
    get<T>(key: string | symbol, ...args: unknown[]): T {
      const option = args[0];
      const fallback =
        args.length === 1 &&
        option &&
        typeof option === 'object' &&
        'infer' in option &&
        option.infer === true
          ? undefined
          : option;
      return (
        Object.hasOwn(configValues, key) ? configValues[key] : fallback
      ) as T;
    },
  });
  let app: NestExpressApplication | undefined;
  let controls: AbuseControls | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const closeResources = async () => {
    readiness.stop();
    realInference?.close();
    realSpeech?.close();
    await Promise.all([
      cfg.database.close(),
      cfg.metadata.close(),
      cfg.authority.close(),
    ]);
  };
  const bindings = InactiveBindings.bind({
    module: InactiveBindings,
    imports: [
      PassportModule,
      JwtModule.register({
        secret: cfg.key,
        signOptions: {
          expiresIn: '7d',
          algorithm: 'HS256',
          ...inactiveJwtScope(cfg.database.config.identity!),
        },
      }),
    ],
    providers: [
      ...composition.providers,
      { provide: PrincipalAllocation, useValue: allocation },
      ...(media
        ? [
            {
              provide: CommunityImageStorage,
              useValue: Object.freeze({
                shared: () => true,
                readShared: composition.mediaRead,
              }),
            },
          ]
        : []),
      {
        provide: PRINCIPAL_AUTHENTICATOR,
        inject: [JwtService, UsersService],
        useFactory: (jwt: JwtService, users: UsersService) =>
          new InactivePrincipalAuthenticator(
            jwt,
            users,
            inactiveJwtScope(cfg.database.config.identity!),
          ),
      },
      { provide: ConfigService, useValue: config },
      { provide: TimelineWriteGate, useValue: discovery },
      { provide: MutationTimeline, useValue: protocol },
      { provide: ReadinessService, useValue: readiness },
      TrafficLifecycle,
      {
        provide: 'INACTIVE_WP1_RESOURCES',
        useValue: { onApplicationShutdown: closeResources },
      },
    ],
    exports: [
      ...composition.providers.map((p) =>
        typeof p === 'function' ? p : 'provide' in p ? p.provide : p,
      ),
      PRINCIPAL_AUTHENTICATOR,
      PrincipalAllocation,
      ...(media ? [CommunityImageStorage] : []),
      ConfigService,
      TimelineWriteGate,
      MutationTimeline,
      ReadinessService,
      TrafficLifecycle,
      JwtModule,
      PassportModule,
    ],
  });
  try {
    // Validate real schema/control/witness before allocating the Nest provider graph.
    await assertCurrent(profile === 'wp2-runtime');
    if ((await cfg.authority.snapshot()).orphan_effect_count === '0')
      await reads.assertCurrent();
    if (media) {
      await media.verifyConfiguration(cfg.metadata);
      await media.checkAvailability();
    }
    controls = new AbuseControls();
    app = await NestFactory.create<NestExpressApplication>(
      {
        module: InactiveApplication,
        imports: [bindings, SecurityModule.withControls(controls)],
        controllers: [
          AppController,
          HealthController,
          AuthController,
          UsersController,
          ProgressController,
          CommunityController,
          LessonsController,
          FlashcardsController,
          AiCoachController,
          PronunciationController,
          ...(media ? [CommunityObjectController] : []),
        ],
        providers: [AppService],
      },
      { bodyParser: false, logger: false, abortOnError: false },
    );
    app.use(composition.middleware);
    const security = app.get(HttpSecurity);
    security.install(app, { allocationRecovery: true });
    app.get(TrafficLifecycle).attach(app);
    security.installBodyParsers(app);
    await app.init();
    await refresh();
    timer = setInterval(() => {
      void refresh();
    }, recheckMs);
    timer.unref();
    return Object.freeze({ app, refresh, allocation, readiness });
  } catch (e) {
    if (!app) controls?.onModuleDestroy();
    await app?.close().catch(() => undefined);
    await closeResources();
    throw e instanceof ApplicationPgError
      ? e
      : new ServiceUnavailableException({
          code: 'BACKEND_NOT_READY',
          message: 'Inactive runtime initialization failed.',
        });
  }
}
