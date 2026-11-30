import type { AuthUser } from '../auth/auth-user.js';

/**
 * Which vendors' data a user may see (SRS §5.1, BR-004): every vendor for
 * platform staff, otherwise only the vendors their vendor roles are tied to
 * (an empty list for drivers and customers, who see only their own records).
 *
 * Services filter their queries with it, e.g.
 * `scope === 'all' ? undefined : inArray(drivers.vendorId, scope)`.
 */
export function vendorScope(user: AuthUser): 'all' | string[] {
  if (user.roles.some((r) => r.scope === 'platform')) return 'all';
  return [
    ...new Set(
      user.roles
        .filter((r) => r.scope === 'vendor' && r.vendorId)
        .map((r) => r.vendorId!),
    ),
  ];
}
