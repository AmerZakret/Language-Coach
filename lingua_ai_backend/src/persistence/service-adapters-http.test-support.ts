// Isolated Nest test harness only; never imported by AppModule.
import {
  Body,
  Controller,
  Headers,
  Inject,
  Post,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersService } from '../users/users.service';
import { UpdateProfileDto } from '../users/dto/update-profile.dto';
import type { createIsolatedServiceAdapters } from './isolated-service-adapters';
import type { createIsolatedWriteRepositories } from './isolated-write-repositories';
type Adapters = ReturnType<typeof createIsolatedServiceAdapters>;
const ADAPTERS = Symbol('synthetic-m4h-adapters');
@Controller('inactive-m4h')
@UseGuards(JwtAuthGuard)
class InactiveController {
  constructor(@Inject(ADAPTERS) private readonly adapters: Adapters) {}
  @Post('profile')
  profile(
    @Headers('authorization') bearer: string,
    @Body() body: UpdateProfileDto,
  ) {
    return this.adapters.updateProfile(bearer, { ...body });
  }
  @Post('chat')
  chat(
    @Headers('authorization') bearer: string,
    @Headers('x-idempotency-key') key: string,
    @Body() body: { message: string; language: 'en' | 'tr' },
  ) {
    return this.adapters.sendMessage(bearer, body, key);
  }
}
export async function serviceAdaptersHttp(
  adapters: Adapters,
  repositories: ReturnType<typeof createIsolatedWriteRepositories>,
  key: string,
) {
  const module = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [InactiveController],
    providers: [
      JwtStrategy,
      {
        provide: ConfigService,
        useValue: new ConfigService({ JWT_SECRET: key }),
      },
      { provide: ADAPTERS, useValue: adapters },
      {
        provide: UsersService,
        useValue: {
          findById: async (id: string) => {
            const a = await repositories.transactions.admit(id.toLowerCase());
            return repositories.transactions.run(a, (tx) =>
              repositories.me(tx),
            );
          },
        },
      },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}
