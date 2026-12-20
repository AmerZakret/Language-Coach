import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { BetaModule } from './beta/beta.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { LessonsModule } from './lessons/lessons.module';
import { ProgressModule } from './progress/progress.module';
import { AiCoachModule } from './ai-coach/ai-coach.module';
import { FlashcardsModule } from './flashcards/flashcards.module';
import { PronunciationModule } from './pronunciation/pronunciation.module';
import { CommunityModule } from './community/community.module';
import { validateEnvironment } from './config/runtime-config';
import { OperationsModule } from './operations/operations.module';
import { SecurityModule } from './security/security.module';
import { LearningModule } from './learning/learning.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === 'production',
      validate: validateEnvironment,
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>('MONGODB_URI'),
        // Driver 7.8 disables timeoutMS. Bound each network phase explicitly.
        serverSelectionTimeoutMS: configService.getOrThrow<number>(
          'READINESS_TIMEOUT_MS',
        ),
        connectTimeoutMS: configService.getOrThrow<number>(
          'READINESS_TIMEOUT_MS',
        ),
        waitQueueTimeoutMS: configService.getOrThrow<number>(
          'READINESS_TIMEOUT_MS',
        ),
        socketTimeoutMS: configService.getOrThrow<number>(
          'READINESS_TIMEOUT_MS',
        ),
        ...(configService.get('NODE_ENV') === 'production' ||
        configService.get('TIMELINE_AUTHORITY_MODE') === 'DURABLE_REQUIRED' ||
        configService.get('DEPLOYMENT_PROFILE') === 'DURABLE_REQUIRED'
          ? {
              autoIndex: false,
              autoCreate: false,
              bufferCommands: false,
              retryAttempts: 1,
              connectionErrorFactory: () =>
                new Error('Database connection unavailable'),
            }
          : {}),
      }),
      inject: [ConfigService],
    }),
    AuthModule,
    BetaModule,
    UsersModule,
    LessonsModule,
    ProgressModule,
    LearningModule,
    AiCoachModule,
    FlashcardsModule,
    PronunciationModule,
    CommunityModule,
    OperationsModule,
    SecurityModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
