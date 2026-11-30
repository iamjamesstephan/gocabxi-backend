import { AuthorizationModule } from '@nestjs/authorization';
import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DenialLogger } from './denial-logger.js';
import { PermissionPolicy } from './permission.policy.js';
import { UserPermissionsService } from './user-permissions.service.js';

/**
 * Permission checks. AuthorizationModule installs a global guard that denies
 * every route declaring no check: use `@RequirePermission()`, `@Can.Anyone()`
 * (any signed-in user; the service must then check) or `@Public()`.
 * Import after AuthModule: its guard must set the user first.
 */
@Global()
@Module({
  imports: [AuthModule, AuthorizationModule.forRoot()],
  providers: [PermissionPolicy, UserPermissionsService, DenialLogger],
  exports: [PermissionPolicy, UserPermissionsService],
})
export class AccessModule {}
