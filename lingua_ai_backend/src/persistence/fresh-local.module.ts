import {
  Controller,
  Get,
  Inject,
  Module,
  Res,
  type DynamicModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { AppController } from '../app.controller';
import { AppService } from '../app.service';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { PRINCIPAL_AUTHENTICATOR } from '../auth/jwt-auth.guard';
import { UsersController } from '../users/users.controller';
import { LessonsController } from '../lessons/lessons.controller';
import { ProgressController } from '../progress/progress.controller';
import { FlashcardsController } from '../flashcards/flashcards.controller';
import { CommunityController } from '../community/community.controller';
import { AiCoachController } from '../ai-coach/ai-coach.controller';
import { PronunciationController } from '../pronunciation/pronunciation.controller';
import { PronunciationService } from '../pronunciation/pronunciation.service';
import { validateEnvironment } from '../config/runtime-config';
import {
  mutationProtocol,
  type TimelineHeaders,
} from '../compatibility/protocol-validation';
import {
  MutationTimeline,
  ServerTimelineError,
  type MutationAdmission,
} from '../operations/mutation-timeline';
import { TimelineWriteGate } from '../operations/timeline-gate';
import { ReadinessService } from '../operations/readiness.service';
import { TrafficLifecycle } from '../operations/traffic-lifecycle.service';
import { SecurityModule } from '../security/security.module';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { ApplicationPgError } from './pg-errors';
import { localFreshRepositoryScope } from './repository-scope';
import { PgUsersRepository } from './users.repository';
import {
  FreshLocalAccounts,
  type FreshAccountTransaction,
} from './fresh-local-accounts';
import {
  createFreshLocalDomainProviders,
  externalEffectUnavailable,
  freshHttpError,
} from './fresh-local-domains';

const FRESH_READINESS = Symbol('fresh-pg-readiness');

@Controller('health')
class FreshLocalHealth {
  constructor(
    @Inject(FRESH_READINESS)
    private readonly checkReady: () => Promise<boolean>,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response) {
    const ready = await this.checkReady();
    response.status(ready ? 200 : 503);
    response.setHeader('Cache-Control', 'no-store');
    return {
      status: ready ? 'ready' : 'not_ready',
      checks: {
        database: ready ? 'ok' : 'failed',
        inference: 'disabled',
        uploads: 'disabled',
      },
    };
  }
}

@Module({})
export class FreshLocalModule {
  static configure(env: NodeJS.ProcessEnv) {
    const settings = validateEnvironment(env, 'postgresql-local');
    const target = applicationPgConfig(env);
    if (
      target.profile !== 'local-fresh' ||
      target.role !== 'lc_app_runtime' ||
      !target.identity ||
      (env.DATA_TIMELINE_ID !== undefined &&
        env.DATA_TIMELINE_ID !== target.identity.databaseInstanceId) ||
      settings.DATA_WRITE_MODE !== 'OPEN' ||
      (env.AI_ENABLED !== undefined && settings.AI_ENABLED !== false) ||
      (env.PRONUNCIATION_ENABLED !== undefined &&
        settings.PRONUNCIATION_ENABLED !== false)
    )
      throw new ApplicationPgError('CONFIGURATION');

    const timeline = target.identity.databaseInstanceId;
    const config = {
      ...settings,
      DATA_TIMELINE_ID: timeline,
      AI_ENABLED: false,
      PRONUNCIATION_ENABLED: false,
    };
    const database = new ApplicationDatabase(target);
    const { scope, transactions } = localFreshRepositoryScope(database);
    const transact: FreshAccountTransaction = (work, readOnly = false) =>
      transactions.run(work, {
        readOnly,
        isolation: readOnly ? 'REPEATABLE READ' : 'READ COMMITTED',
      });
    const issuer = 'linguaai-local-postgresql';
    const audience = timeline;
    const jwt = new JwtService({
      secret: config.JWT_SECRET,
      signOptions: { algorithm: 'HS256', expiresIn: '7d', issuer, audience },
    });
    const users = new PgUsersRepository(scope);
    const accounts = new FreshLocalAccounts(users, transact, jwt, {
      issuer,
      audience,
    });
    const policy = config.CLIENT_PROTOCOL_POLICY;
    const build = config.RELEASE_BUILD_ID;
    let stopping = false;
    let healthy = false;
    const assertCurrent = async () => {
      if (stopping) throw new ServerTimelineError('BACKEND_NOT_READY');
      return transact(() => Promise.resolve(), true).catch(freshHttpError);
    };
    const checkReady = async () => {
      healthy = await assertCurrent().then(
        () => !stopping,
        () => false,
      );
      return healthy;
    };
    const gate: Pick<TimelineWriteGate, 'discovery'> = {
      discovery: async () => {
        try {
          await assertCurrent();
          return { dataTimelineId: timeline, timelineWriteState: 'OPEN' };
        } catch {
          return { dataTimelineId: null, timelineWriteState: 'UNAVAILABLE' };
        }
      },
    };
    const protocol: Pick<MutationTimeline, 'admit' | 'run'> = {
      admit: async (
        headers: TimelineHeaders = {},
      ): Promise<MutationAdmission> => {
        const version = mutationProtocol(headers, policy, build);
        const declared = headers['x-data-timeline'];
        if (version >= 2 && declared === undefined)
          throw new ServerTimelineError('SERVER_TIMELINE_REQUIRED');
        if (declared !== undefined && declared !== timeline)
          throw new ServerTimelineError('SERVER_TIMELINE_CHANGED');
        await assertCurrent();
        return {
          dataTimelineId: timeline,
          protocol: version,
          legacyReceipts: false,
        };
      },
      run: (admission, work) => {
        if (stopping || admission.dataTimelineId !== timeline)
          throw new ServerTimelineError('BACKEND_NOT_READY');
        return work();
      },
    };
    const bindings: DynamicModule = {
      module: FreshLocalModule,
      global: true,
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          validatePredefined: false,
          skipProcessEnv: true,
          isGlobal: true,
          load: [() => config],
        }),
        SecurityModule,
      ],
      controllers: [
        AppController,
        AuthController,
        UsersController,
        LessonsController,
        ProgressController,
        FlashcardsController,
        CommunityController,
        AiCoachController,
        PronunciationController,
        FreshLocalHealth,
      ],
      providers: [
        AppService,
        TrafficLifecycle,
        { provide: ApplicationDatabase, useValue: database },
        { provide: FRESH_READINESS, useValue: checkReady },
        {
          provide: AuthService,
          useValue: {
            register: (...args: Parameters<FreshLocalAccounts['register']>) =>
              accounts.register(...args).catch(freshHttpError),
            login: (...args: Parameters<FreshLocalAccounts['login']>) =>
              accounts.login(...args).catch(freshHttpError),
            guest: () => accounts.guest().catch(freshHttpError),
          },
        },
        {
          provide: PRINCIPAL_AUTHENTICATOR,
          useValue: {
            authenticate: (authorization: unknown) =>
              accounts.authenticate(authorization).catch(freshHttpError),
          },
        },
        { provide: TimelineWriteGate, useValue: gate },
        { provide: MutationTimeline, useValue: protocol },
        {
          provide: ReadinessService,
          useValue: {
            stop: () => {
              stopping = true;
            },
            snapshot: () => ({
              status: !stopping && healthy ? 'ready' : 'not_ready',
            }),
          },
        },
        {
          provide: PronunciationService,
          useValue: { assess: externalEffectUnavailable },
        },
        ...createFreshLocalDomainProviders(scope, transact, timeline, users),
      ],
      exports: [TimelineWriteGate, MutationTimeline],
    };
    return { bindings, checkReady };
  }
}
