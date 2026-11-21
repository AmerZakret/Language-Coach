import {
  Inject,
  Injectable,
  Optional,
  type ExecutionContext,
  type CanActivate,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

export const PRINCIPAL_AUTHENTICATOR = Symbol('principal-authenticator');
export interface PrincipalAuthenticator {
  authenticate(authorization: unknown): Promise<unknown>;
}

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    @Optional()
    @Inject(PRINCIPAL_AUTHENTICATOR)
    private readonly principal?: PrincipalAuthenticator,
  ) {
    super();
  }
  canActivate(
    context: ExecutionContext,
  ): ReturnType<CanActivate['canActivate']> {
    if (!this.principal) return super.canActivate(context);
    const request = context
      .switchToHttp()
      .getRequest<{ headers: { authorization?: unknown }; user?: unknown }>();
    return this.principal
      .authenticate(request.headers.authorization)
      .then((user) => {
        request.user = user;
        return true;
      });
  }
}
