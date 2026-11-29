import type { PasswordHasher } from '@nestjs/authentication';
import { Logger } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import { roles, userRoles, users } from '../database/schema.js';
import { maskMobile, normalizeEmail, normalizeMobile } from './contact.js';

export const MIN_PASSWORD_LENGTH = 12;

export interface SuperAdminSettings {
  name?: string;
  mobile?: string;
  email?: string;
  password?: string;
}

export type BootstrapResult = 'created' | 'exists' | 'skipped';

/**
 * Creates the first Super Admin from SUPER_ADMIN_* settings when the platform
 * has none. Does nothing once an active Super Admin exists, so the settings can
 * (and should) be removed after the first successful start.
 *
 * Throws on invalid settings with a message naming each problem (main.ts logs
 * it and keeps the API running).
 */
export async function bootstrapSuperAdmin(
  db: PgAsyncDatabase<any, any>,
  settings: SuperAdminSettings,
  hasher: PasswordHasher,
): Promise<BootstrapResult> {
  const logger = new Logger('SuperAdmin');

  const [existing] = await db
    .select({ id: users.id })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        eq(roles.key, 'super_admin'),
        isNull(roles.vendorId),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
      ),
    )
    .limit(1);
  if (existing) {
    if (settings.password) {
      logger.warn(
        'A Super Admin already exists: remove SUPER_ADMIN_PASSWORD from the environment.',
      );
    }
    return 'exists';
  }

  if (!settings.name && !settings.mobile && !settings.password) {
    logger.warn(
      'No Super Admin exists. Set SUPER_ADMIN_NAME, SUPER_ADMIN_MOBILE and SUPER_ADMIN_PASSWORD to create one.',
    );
    return 'skipped';
  }

  const name = settings.name?.trim();
  const mobile = settings.mobile ? normalizeMobile(settings.mobile) : null;
  const email = settings.email ? normalizeEmail(settings.email) : null;
  const problems = [
    !name && 'SUPER_ADMIN_NAME is required',
    !mobile &&
      'SUPER_ADMIN_MOBILE must be a mobile number with country code, e.g. +919876543210',
    settings.email &&
      !email &&
      'SUPER_ADMIN_EMAIL is not a valid email address',
    (settings.password?.length ?? 0) < MIN_PASSWORD_LENGTH &&
      `SUPER_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`,
  ].filter(Boolean);
  if (problems.length > 0) {
    throw new Error(`Cannot create the Super Admin: ${problems.join('; ')}`);
  }

  const passwordHash = await hasher.hash(settings.password!);

  await db.transaction(async (tx) => {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'super_admin'), isNull(roles.vendorId)));
    if (!role) throw new Error('The super_admin role has not been seeded');

    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.mobile, mobile!), isNull(users.deletedAt)));
    if (taken) {
      throw new Error(
        `Cannot create the Super Admin: a user with mobile ${maskMobile(mobile!)} already exists`,
      );
    }

    const [user] = await tx
      .insert(users)
      .values({
        fullName: name!,
        mobile: mobile!,
        email,
        passwordHash,
        status: 'active',
        department: 'Administration',
      })
      .returning({ id: users.id });
    await tx.insert(userRoles).values({ userId: user.id, roleId: role.id });
    await recordAudit(tx, {
      action: 'users.create',
      module: 'users',
      entityType: 'user',
      entityId: user.id,
      newValue: {
        fullName: name,
        mobile: maskMobile(mobile!),
        email,
        roles: ['super_admin'],
      },
      reason: 'First Super Admin created from SUPER_ADMIN_* settings',
    });
  });

  logger.log(
    `Created the first Super Admin (${maskMobile(mobile!)}). Remove SUPER_ADMIN_PASSWORD from the environment now.`,
  );
  return 'created';
}
