import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import {
  permissions,
  rolePermissions,
  roles,
  type Role,
} from '../database/schema.js';
import { SYSTEM_ROLES } from './system-roles.js';

const SYSTEM_ORDER = new Map<string, number>(
  SYSTEM_ROLES.map((r, i) => [r.key, i]),
);

@Injectable()
export class RolesService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** System roles (not vendor custom roles), in the order of SYSTEM_ROLES. */
  async listSystemRoles(): Promise<Role[]> {
    const rows = await this.db
      .select()
      .from(roles)
      .where(isNull(roles.vendorId))
      .orderBy(asc(roles.key));
    const rank = (key: string) => SYSTEM_ORDER.get(key) ?? SYSTEM_ORDER.size;
    return rows.sort((a, b) => rank(a.key) - rank(b.key));
  }

  /** Permission keys of a system role, sorted; `null` if there is no such role. */
  async listSystemRolePermissions(roleKey: string): Promise<string[] | null> {
    const [role] = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, roleKey), isNull(roles.vendorId)));
    if (!role) return null;

    const rows = await this.db
      .select({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(eq(rolePermissions.roleId, role.id))
      .orderBy(asc(permissions.key));
    return rows.map((r) => r.key);
  }
}
