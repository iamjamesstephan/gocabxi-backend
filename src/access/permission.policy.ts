import { Can, Policy, type PolicyBefore } from '@nestjs/authorization';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../permissions/permission-catalog.js';
import { vendorScope } from './data-scope.js';
import { UserPermissionsService } from './user-permissions.service.js';

/** `/api/v1/admin/...`: the GoCabxi admin panel. */
const ADMIN_PATH = /^\/api\/v\d+\/admin(?:[/?]|$)/;

/** Role-based checks against the `permissions` catalog (SRS §5.1, SEC-002). */
@Policy()
export class PermissionPolicy implements PolicyBefore<AuthUser> {
  constructor(private readonly userPermissions: UserPermissionsService) {}

  /** Super Admin may do everything (SRS §5). */
  before(user: AuthUser | null) {
    if (user?.roles.some((r) => r.key === 'super_admin')) return true;
  }

  /**
   * Whether the user holds `permission` through any of their roles. Admin
   * routes are for platform staff only: vendor roles hold some of the same
   * permissions (bookings.view, drivers.edit…) for their own portal, and the
   * admin services do not filter by vendor (BR-004).
   */
  async has(
    user: AuthUser | null,
    permission: PermissionKey,
    adminRoute = false,
  ) {
    if (!user || !(await this.userPermissions.has(user.id, permission)))
      return false;
    if (adminRoute && vendorScope(user) !== 'all')
      throw new ForbiddenException('This is for GoCabxi staff');
    return true;
  }
}

function isAdminRoute(context: ExecutionContext) {
  if (context.getType() !== 'http') return false;
  const req = context
    .switchToHttp()
    .getRequest<{ originalUrl?: string; url?: string }>();
  return ADMIN_PATH.test(req.originalUrl ?? req.url ?? '');
}

/**
 * Requires a permission on a route or controller, e.g.
 * `@RequirePermission('vendors.approve')`. 401 without a token, 403 without
 * the permission, and 403 for non-staff on `/admin` routes. Data scope (which
 * vendor's rows) is still the service's job on vendor routes.
 */
export const RequirePermission = (permission: PermissionKey) =>
  Can(PermissionPolicy, 'has', (context: ExecutionContext) => [
    permission,
    isAdminRoute(context),
  ]);
