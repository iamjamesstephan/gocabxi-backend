// Drizzle table definitions. After changing them, run `npm run db:generate`,
// read the generated SQL in ./drizzle and commit it.
import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Which kind of account a role belongs to (SRS §5). */
export const roleScope = pgEnum('role_scope', [
  'platform',
  'vendor',
  'driver',
  'customer',
]);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stable machine name, e.g. `super_admin`. Code refers to roles by key. */
    key: varchar('key', { length: 64 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: text('description'),
    scope: roleScope('scope').notNull(),
    /** Set only for a vendor's custom roles; the FK is added with the vendors table. */
    vendorId: uuid('vendor_id'),
    /** Built-in roles are seeded by the app and cannot be deleted. */
    isSystem: boolean('is_system').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    // System roles: key is unique platform-wide.
    uniqueIndex('roles_key_system_unique')
      .on(t.key)
      .where(sql`${t.vendorId} is null`),
    // Custom vendor roles: key is unique within one vendor.
    uniqueIndex('roles_vendor_key_unique')
      .on(t.vendorId, t.key)
      .where(sql`${t.vendorId} is not null`),
  ],
);

export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;

/** One row per `<module>.<action>` in src/permissions/permission-catalog.ts. */
export const permissions = pgTable(
  'permissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. `bookings.view`. Code refers to permissions by key. */
    key: varchar('key', { length: 100 }).notNull().unique(),
    module: varchar('module', { length: 50 }).notNull(),
    action: varchar('action', { length: 50 }).notNull(),
    description: text('description'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('permissions_module_action_unique').on(t.module, t.action),
  ],
);

export type Permission = typeof permissions.$inferSelect;

/** Which role has which permission. Super Admin edits these rows. */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.permissionId] }),
    // The primary key covers lookups by role; this covers "who has permission X".
    index('role_permissions_permission_idx').on(t.permissionId),
  ],
);
