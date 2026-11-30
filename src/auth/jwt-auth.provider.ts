import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import type { AuthUser } from './auth-user.js';
import { AuthUsersService } from './auth-users.service.js';

/**
 * `Authorization: Bearer <access token>`. Loads the user on every request, so
 * a suspended or deleted user, or a changed role, takes effect at once.
 */
@Injectable()
export class JwtAuth extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly authUsers: AuthUsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this, { order: 1 });
  }

  validate({ sub }: JwtClaims) {
    return sub ? this.authUsers.findActiveById(sub) : null;
  }
}
