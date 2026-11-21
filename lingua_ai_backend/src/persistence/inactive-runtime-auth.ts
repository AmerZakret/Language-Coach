import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ExtractJwt } from 'passport-jwt';
import type { PrincipalAuthenticator } from '../auth/jwt-auth.guard';
import { UsersService } from '../users/users.service';

/** Per-container verifier. No registration in Passport's process-global strategy
 * registry, so independent Nest containers cannot replace each other's tenant.
 */
export class InactivePrincipalAuthenticator implements PrincipalAuthenticator {
  constructor(
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly scope: Readonly<{ issuer: string; audience: string }>,
  ) {}
  async authenticate(authorization: unknown) {
    const denied = () =>
      new UnauthorizedException('User not found or session invalid');
    if (typeof authorization !== 'string' || authorization.length > 8192)
      throw denied();
    const token = ExtractJwt.fromAuthHeaderAsBearerToken()({
      headers: { authorization },
    });
    if (!token) throw denied();
    let subject: string;
    try {
      const payload = await this.jwt.verifyAsync<{ sub: unknown }>(token, {
        algorithms: ['HS256'],
        ignoreExpiration: false,
        ...this.scope,
      });
      if (
        typeof payload.sub !== 'string' ||
        !/^[a-f0-9]{24}$/i.test(payload.sub)
      )
        throw denied();
      subject = payload.sub;
    } catch {
      throw denied();
    }
    // Principal lookup uses the existing request-bound PG service and fresh fence.
    const user = await this.users.findById(subject);
    if (!user) throw denied();
    return user;
  }
}
