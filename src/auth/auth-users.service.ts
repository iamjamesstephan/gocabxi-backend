import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import {
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '../database/schema.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import type { AuthUser } from './auth-user.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The user queries sign-in needs. The password hash never leaves this class. */
@Injectable()
export class AuthUsersService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** An active, not deleted user with their roles, or `null`. */
  async findActiveById(id: string): Promise<AuthUser | null> {
    if (!UUID.test(id)) return null;
    const [user] = await this.db
      .select({
        id: users.id,
        fullName: users.fullName,
        mobile: users.mobile,
        email: users.email,
      })
      .from(users)
      .where(
        and(
          eq(users.id, id),
          eq(users.status, 'active'),
          isNull(users.deletedAt),
        ),
      );
    if (!user) return null;
    const held = await this.db
      .select({
        key: roles.key,
        scope: roles.scope,
        vendorId: userRoles.vendorId,
      })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, id))
      .orderBy(asc(roles.key));
    return { ...user, roles: held };
  }

  /**
   * The account an email or mobile number signs in to, with its password hash,
   * or `null`. Any status is returned: the caller decides, after the hash check.
   */
  async findCredentials(identifier: string): Promise<{
    userId: string;
    status: 'active' | 'inactive' | 'suspended';
    passwordHash: string | null;
  } | null> {
    const email = identifier.includes('@') ? normalizeEmail(identifier) : null;
    const mobile = email ? null : normalizeMobile(identifier);
    if (!email && !mobile) return null;
    const [row] = await this.db
      .select({
        userId: users.id,
        status: users.status,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(
        and(
          email ? eq(users.email, email) : eq(users.mobile, mobile!),
          isNull(users.deletedAt),
        ),
      );
    return row ?? null;
  }

  async recordSignIn(userId: string, newPasswordHash?: string): Promise<void> {
    await this.db
      .update(users)
      .set({
        lastLoginAt: new Date(),
        ...(newPasswordHash ? { passwordHash: newPasswordHash } : {}),
      })
      .where(eq(users.id, userId));
  }

  /** Permission keys granted through any of the user's roles, sorted. */
  async permissionKeys(userId: string): Promise<string[]> {
    const held = this.db
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(eq(userRoles.userId, userId));
    const rows = await this.db
      .selectDistinct({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(inArray(rolePermissions.roleId, held))
      .orderBy(asc(permissions.key));
    return rows.map((r) => r.key);
  }
}
