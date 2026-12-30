/**
 * Every permission the platform knows, as `<module>.<action>`.
 * Modules and actions come from the Super Admin UI document §25 (Roles &
 * Permissions); `roles` is added for role management (§33).
 *
 * This file is the source of truth: on startup each entry is upserted into the
 * `permissions` table. A permission removed here stays in the database (and in
 * any role that has it) until removed there, so rename with care.
 *
 * Vendor users get the same keys as platform staff (e.g. `drivers.create`);
 * which rows they can touch is limited by their vendor, not by the key.
 */

export const PERMISSION_ACTIONS = {
  view: 'View',
  create: 'Create',
  edit: 'Edit',
  delete: 'Delete or deactivate',
  approve: 'Approve',
  reject: 'Reject',
  assign: 'Assign',
  reassign: 'Reassign',
  refund: 'Refund',
  export: 'Export',
  configure: 'Configure',
} as const;

export type PermissionAction = keyof typeof PERMISSION_ACTIONS;

type ModuleDef = {
  label: string;
  actions: readonly PermissionAction[];
  /** Overrides for descriptions where the generic "<Action> <label>" is unclear. */
  descriptions?: Partial<Record<PermissionAction, string>>;
};

export const PERMISSION_MODULES = {
  dashboard: { label: 'dashboard', actions: ['view'] },
  customers: {
    label: 'customers',
    actions: ['view', 'create', 'edit', 'delete', 'export'],
  },
  bookings: {
    label: 'bookings',
    actions: [
      'view',
      'create',
      'edit',
      'delete',
      'assign',
      'reassign',
      'export',
    ],
    descriptions: {
      delete: 'Cancel bookings',
      assign: 'Offer bookings to vendors',
      reassign: 'Reassign bookings to another vendor or driver',
    },
  },
  vendors: {
    label: 'vendors',
    actions: [
      'view',
      'create',
      'edit',
      'delete',
      'approve',
      'reject',
      'export',
      'configure',
    ],
    descriptions: {
      delete: 'Suspend or deactivate vendors',
      configure: 'Configure vendor commercial terms and service areas',
    },
  },
  drivers: {
    label: 'drivers',
    actions: [
      'view',
      'create',
      'edit',
      'delete',
      'approve',
      'reject',
      'export',
    ],
    descriptions: { delete: 'Suspend or deactivate drivers' },
  },
  vehicles: {
    label: 'vehicles',
    actions: [
      'view',
      'create',
      'edit',
      'delete',
      'approve',
      'reject',
      'export',
    ],
  },
  dispatch: {
    label: 'dispatch',
    actions: ['view', 'approve', 'reject', 'assign', 'reassign', 'configure'],
    descriptions: {
      view: 'View booking offers and dispatch status',
      approve: 'Accept booking offers',
      reject: 'Reject booking offers',
      assign: 'Assign a driver and vehicle to a booking',
      reassign: 'Replace the assigned driver or vehicle before trip start',
      configure: 'Configure dispatch rules and response SLAs',
    },
  },
  pricing: {
    label: 'pricing',
    actions: ['view', 'create', 'edit', 'delete', 'configure'],
    descriptions: {
      edit: 'Edit pricing rules and override fares (with reason)',
    },
  },
  payments: { label: 'payments', actions: ['view', 'export'] },
  refunds: {
    label: 'refunds',
    actions: ['view', 'approve', 'reject', 'refund', 'export'],
    descriptions: { refund: 'Initiate refunds' },
  },
  invoices: { label: 'invoices', actions: ['view', 'create', 'export'] },
  settlements: {
    label: 'vendor settlements',
    actions: ['view', 'create', 'approve', 'export'],
  },
  coupons: { label: 'coupons', actions: ['view', 'create', 'edit', 'delete'] },
  corporate: {
    label: 'corporate accounts',
    actions: ['view', 'create', 'edit', 'delete', 'approve', 'configure'],
    descriptions: {
      create: 'Create corporate accounts and book for companies',
      edit: 'Edit corporate accounts and their authorised users',
      delete: 'Suspend corporate accounts',
      approve: 'Approve or reject corporate bookings',
      configure: 'Set credit terms and contract discounts',
    },
  },
  support: {
    label: 'support tickets',
    actions: ['view', 'create', 'edit', 'assign', 'export'],
  },
  notifications: {
    label: 'notifications',
    actions: ['view', 'create', 'configure'],
    descriptions: {
      create: 'Send notifications',
      configure: 'Configure notification templates and channels',
    },
  },
  reports: { label: 'reports', actions: ['view', 'export'] },
  cms: { label: 'CMS content', actions: ['view', 'create', 'edit', 'delete'] },
  careers: {
    label: 'careers',
    actions: ['view', 'create', 'edit', 'delete'],
    descriptions: {
      view: 'View job openings and applications (with resumes)',
      edit: 'Edit job openings and review applications',
    },
  },
  users: {
    label: 'users',
    actions: ['view', 'create', 'edit', 'delete'],
  },
  roles: {
    label: 'roles and permissions',
    actions: ['view', 'create', 'edit', 'delete', 'assign'],
    descriptions: {
      edit: "Edit roles and change a role's permissions",
      assign: 'Assign roles to users',
    },
  },
  master_data: {
    label: 'master data (service types, vehicle categories, cities)',
    actions: ['view', 'create', 'edit'],
    descriptions: {
      edit: 'Edit master data, including activating and deactivating entries',
    },
  },
  settings: {
    label: 'system settings',
    actions: ['view', 'configure'],
  },
  audit_logs: { label: 'audit logs', actions: ['view', 'export'] },
} as const satisfies Record<string, ModuleDef>;

export type PermissionModule = keyof typeof PERMISSION_MODULES;

export type PermissionKey = {
  [
    M in PermissionModule
  ]: `${M}.${(typeof PERMISSION_MODULES)[M]['actions'][number]}`;
}[PermissionModule];

export interface PermissionDef {
  key: PermissionKey;
  module: PermissionModule;
  action: PermissionAction;
  description: string;
}

export const PERMISSIONS: readonly PermissionDef[] = Object.entries(
  PERMISSION_MODULES,
).flatMap(([module, def]: [string, ModuleDef]) =>
  def.actions.map((action) => ({
    key: `${module}.${action}` as PermissionKey,
    module: module as PermissionModule,
    action,
    description:
      def.descriptions?.[action] ??
      `${PERMISSION_ACTIONS[action]} ${def.label}`,
  })),
);
