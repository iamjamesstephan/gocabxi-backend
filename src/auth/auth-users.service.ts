import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { Database } from '../database/database.module.js';
import {
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '../database/schema.js';
import {
  maskMobile,
  normalizeEmail,
  normalizeMobile,
} from '../users/contact.js';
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

  /** The account a mobile number (E.164) belongs to, with its role scopes. */
  async findByMobile(mobile: string): Promise<{
    userId: string;
    status: 'active' | 'inactive' | 'suspended';
    scopes: ('platform' | 'vendor' | 'driver' | 'customer')[];
  } | null> {
    const [user] = await this.db
      .select({ userId: users.id, status: users.status })
      .from(users)
      .where(and(eq(users.mobile, mobile), isNull(users.deletedAt)));
    if (!user) return null;
    const held = await this.db
      .select({ scope: roles.scope })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, user.userId));
    return { ...user, scopes: held.map((r) => r.scope) };
  }

  /**
   * Creates a customer account for a verified mobile number, with the
   * `customer` role and an audit entry, in one transaction. If the number was
   * registered meanwhile (a concurrent first sign-in), returns that account.
   */
  async createCustomer(mobile: string, fullName: string): Promise<string> {
    try {
      return await this.db.transaction(async (tx) => {
        const [role] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.key, 'customer'), isNull(roles.vendorId)));
        const [user] = await tx
          .insert(users)
          .values({
            fullName,
            mobile,
            status: 'active',
            mobileVerifiedAt: new Date(),
          })
          .returning({ id: users.id });
        await tx.insert(userRoles).values({ userId: user.id, roleId: role.id });
        await recordAudit(tx, {
          action: 'users.create',
          module: 'users',
          actor: { userId: user.id, roles: ['customer'] },
          entityType: 'user',
          entityId: user.id,
          newValue: { mobile: maskMobile(mobile), roles: ['customer'] },
          reason: 'Customer registered by OTP sign-in',
        });
        return user.id;
      });
    } catch (error) {
      const existing = await this.findByMobile(mobile);
      if (existing) return existing.userId;
      throw error;
    }
  }

  /** Marks an OTP sign-in: the mobile number is now verified. */
  async recordOtpSignIn(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({
        lastLoginAt: new Date(),
        mobileVerifiedAt: sql`coalesce(${users.mobileVerifiedAt}, now())`,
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
