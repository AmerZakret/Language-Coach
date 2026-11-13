// Actual production controller/DTO/Passport contracts, isolated test module only.
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { AuthController } from '../auth/auth.controller';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersController } from '../users/users.controller';
import { ProgressController } from '../progress/progress.controller';
import { CommunityController } from '../community/community.controller';
import type { createInactiveContractProviders } from './inactive-contract-providers';

export async function inactiveContractHttp(
  composition: ReturnType<typeof createInactiveContractProviders>,
  key: string,
) {
  const module = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [
      AuthController,
      UsersController,
      ProgressController,
      CommunityController,
    ],
    providers: [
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
