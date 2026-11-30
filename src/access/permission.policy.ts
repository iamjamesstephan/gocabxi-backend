import { Can, Policy, type PolicyBefore } from '@nestjs/authorization';
import type { AuthUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../permissions/permission-catalog.js';
import { UserPermissionsService } from './user-permissions.service.js';

/** Role-based checks against the `permissions` catalog (SRS §5.1, SEC-002). */
@Policy()
export class PermissionPolicy implements PolicyBefore<AuthUser> {
  constructor(private readonly userPermissions: UserPermissionsService) {}

  /** Super Admin may do everything (SRS §5). */
  before(user: AuthUser | null) {
    if (user?.roles.some((r) => r.key === 'super_admin')) return true;
  }

  /** Whether the user holds `permission` through any of their roles. */
  has(user: AuthUser | null, permission: PermissionKey) {
    return user ? this.userPermissions.has(user.id, permission) : false;
  }
}

/**
 * Requires a permission on a route or controller, e.g.
 * `@RequirePermission('vendors.approve')`. 401 without a token, 403 without
 * the permission. Data scope (which vendor's rows) is still the service's job.
 */
export const RequirePermission = (permission: PermissionKey) =>
  Can(PermissionPolicy, 'has', () => [permission]);
