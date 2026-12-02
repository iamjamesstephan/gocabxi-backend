import type { SystemRoleKey } from '../roles/system-roles.js';
import {
  PERMISSIONS,
  type PermissionKey,
  type PermissionModule,
} from './permission-catalog.js';

/** Every action of the given modules. */
function all(...modules: PermissionModule[]): PermissionKey[] {
  return PERMISSIONS.filter((p) => modules.includes(p.module)).map(
    (p) => p.key,
  );
}

/**
 * Starting permissions for each system role (SRS §5, Super Admin UI §24-25,
 * Vendor UI §22). They are granted only when a permission is first created, so
 * changes Super Admin makes later are kept across restarts.
 *
 * `super_admin` is not listed: it is granted every permission on each start.
 * `driver` and `customer` have none: they act only on their own trips and
 * bookings, which is checked by ownership rather than by permission.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<
  Exclude<SystemRoleKey, 'super_admin'>,
  readonly PermissionKey[]
> = {
  admin: [
    ...all(
      'dashboard',
      'customers',
      'bookings',
      'vendors',
      'drivers',
      'vehicles',
      'dispatch',
      'pricing',
      'payments',
      'refunds',
      'invoices',
      'settlements',
      'coupons',
      'support',
      'notifications',
      'reports',
      'cms',
      'master_data',
    ),
    'users.view',
    'roles.view',
    'settings.view',
  ],
  operations_executive: [
    'dashboard.view',
    'master_data.view',
    'customers.view',
    'customers.create',
    'customers.edit',
    'bookings.view',
    'bookings.create',
    'bookings.edit',
    'bookings.delete',
    'bookings.assign',
    'bookings.reassign',
    'vendors.view',
    'drivers.view',
    'vehicles.view',
    'dispatch.view',
    'dispatch.assign',
    'dispatch.reassign',
    'pricing.view',
    'support.view',
    'support.create',
    'support.edit',
    'notifications.view',
    'reports.view',
  ],
  customer_support: [
    'dashboard.view',
    'master_data.view',
    'customers.view',
    'customers.edit',
    'bookings.view',
    'payments.view',
    'refunds.view',
    'support.view',
    'support.create',
    'support.edit',
    'support.assign',
    'notifications.view',
  ],
  finance: [
    'dashboard.view',
    'master_data.view',
    'customers.view',
    'bookings.view',
    'vendors.view',
    ...all('payments', 'refunds', 'invoices', 'settlements'),
    'reports.view',
    'reports.export',
  ],
  marketing: [
    'dashboard.view',
    ...all('coupons', 'cms'),
    'notifications.view',
    'notifications.create',
    'reports.view',
  ],
  vendor_admin: [
    'dashboard.view',
    'bookings.view',
    'dispatch.view',
    'dispatch.approve',
    'dispatch.reject',
    'dispatch.assign',
    'dispatch.reassign',
    'drivers.view',
    'drivers.create',
    'drivers.edit',
    'drivers.delete',
    'vehicles.view',
    'vehicles.create',
    'vehicles.edit',
    'vehicles.delete',
    'invoices.view',
    'settlements.view',
    'support.view',
    'support.create',
    'notifications.view',
    'reports.view',
    'users.view',
    'users.create',
    'users.edit',
    'users.delete',
    'roles.view',
    'roles.assign',
  ],
  vendor_dispatcher: [
    'dashboard.view',
    'bookings.view',
    'dispatch.view',
    'dispatch.approve',
    'dispatch.reject',
    'dispatch.assign',
    'dispatch.reassign',
    'drivers.view',
    'vehicles.view',
    'notifications.view',
  ],
  driver: [],
  customer: [],
};
