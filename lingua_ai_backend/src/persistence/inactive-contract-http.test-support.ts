// Actual production controller/DTO/Passport contracts, isolated test module only.
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { LessonsController } from '../lessons/lessons.controller';
import { FlashcardsController } from '../flashcards/flashcards.controller';
import { AiCoachController } from '../ai-coach/ai-coach.controller';
import { AuthController } from '../auth/auth.controller';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersController } from '../users/users.controller';
import { ProgressController } from '../progress/progress.controller';
import { CommunityController } from '../community/community.controller';
import type { createInactiveContractProviders } from './inactive-contract-providers';
import { AppController } from '../app.controller';
import { AppService } from '../app.service';
import { HealthController } from '../operations/health.controller';
import { ReadinessService } from '../operations/readiness.service';
import { PronunciationController } from '../pronunciation/pronunciation.controller';

export async function inactiveContractHttp(
  composition: ReturnType<typeof createInactiveContractProviders>,
  key: string,
) {
  const module = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({
        secret: key,
        signOptions: { expiresIn: '7d', algorithm: 'HS256' },
      }),
    ],
    controllers: [
      AppController,
      HealthController,
      PronunciationController,
      AuthController,
      UsersController,
      ProgressController,
      CommunityController,
      LessonsController,
      FlashcardsController,
      AiCoachController,
    ],
    providers: [
      AppService,
      // Full readiness remains unsupported. Never advertise a partial graph as ready.
      {
        provide: ReadinessService,
        useValue: Object.freeze({
          snapshot: () => ({
            status: 'not_ready',
            checks: {
              database: 'pending',
              transactions: 'pending',
              indexes: 'pending',
              uploads: 'pending',
              timeline: 'pending',
            },
          }),
        }),
      },
      ...composition.providers,
      JwtStrategy,
      {
        provide: ConfigService,
        useValue: new ConfigService({ JWT_SECRET: key }),
      },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.use(composition.middleware);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return { app, module };
}
