import { and, inArray, isNull, sql } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { permissions, rolePermissions, roles } from '../database/schema.js';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions.js';
import { PERMISSIONS } from './permission-catalog.js';

/**
 * Upserts the permission catalog, then grants:
 * - every permission to `super_admin` (always);
 * - each newly created permission to the system roles whose defaults list it.
 *
 * Grants are only made for permissions created in this run, so a permission
 * Super Admin later removes from a role is not added back on restart.
 * Run after the system roles are seeded.
 */
export async function seedPermissions(
  db: PgAsyncDatabase<any, any>,
): Promise<{ created: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(permissions)
      .values(
        PERMISSIONS.map(({ key, module, action, description }) => ({
          key,
          module,
          action,
          description,
        })),
      )
      .onConflictDoUpdate({
        target: permissions.key,
        set: {
          module: sql`excluded.module`,
          action: sql`excluded.action`,
          description: sql`excluded.description`,
          updatedAt: sql`now()`,
        },
      })
      // xmax = 0 only for rows this statement inserted (not updated).
      .returning({
        id: permissions.id,
        key: permissions.key,
        created: sql<boolean>`(xmax = 0)`,
      });

    const idByKey = new Map(rows.map((r) => [r.key, r.id]));
    const createdKeys = new Set(
      rows.filter((r) => r.created).map((r) => r.key),
    );

    const systemRoles = await tx
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(
        and(
          isNull(roles.vendorId),
          inArray(roles.key, [
            'super_admin',
            ...Object.keys(DEFAULT_ROLE_PERMISSIONS),
          ]),
        ),
      );

    const grants: { roleId: string; permissionId: string }[] = [];
    for (const role of systemRoles) {
      if (role.key === 'super_admin') {
        for (const id of idByKey.values()) {
          grants.push({ roleId: role.id, permissionId: id });
        }
        continue;
      }
      const defaults =
        DEFAULT_ROLE_PERMISSIONS[
          role.key as keyof typeof DEFAULT_ROLE_PERMISSIONS
        ];
      for (const key of defaults) {
        if (createdKeys.has(key)) {
          grants.push({ roleId: role.id, permissionId: idByKey.get(key)! });
        }
      }
    }

    if (grants.length > 0) {
      await tx.insert(rolePermissions).values(grants).onConflictDoNothing();
    }
    return { created: createdKeys.size };
  });
}
