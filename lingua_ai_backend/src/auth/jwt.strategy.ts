import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { isMongoId } from 'class-validator';
import type { Request } from 'express';
import { UsersService } from '../users/users.service';

interface JwtPayload {
  sub: string;
  email: string;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      passReqToCallback: true,
      algorithms: ['HS256'],
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(request: Request, payload: JwtPayload) {
    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      !isMongoId(payload.sub)
    ) {
      throw new UnauthorizedException('User not found or session invalid');
    }
    const expires = payload.exp ?? (payload.iat ?? 0) + 7 * 24 * 60 * 60;
    if (!Number.isSafeInteger(expires) || expires <= Date.now() / 1000)
      throw new UnauthorizedException();
    const bearer = ExtractJwt.fromAuthHeaderAsBearerToken()(request);
    if (!bearer) throw new UnauthorizedException();
    const user = await this.usersService.findById(payload.sub, bearer);
    if (!user) {
      throw new UnauthorizedException('User not found or session invalid');
    }
    return user;
  }
}
