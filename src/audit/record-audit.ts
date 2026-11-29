import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { auditLogs } from '../database/schema.js';
import type { PermissionModule } from '../permissions/permission-catalog.js';

/** Keys never written to `previous_value` / `new_value`, at any depth. */
const SECRET_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'otp',
  'secret',
]);

export interface AuditEntry {
  /** `<module>.<verb>`, e.g. `users.create`. */
  action: string;
  module: PermissionModule | 'auth';
  /** Omit for actions the system takes by itself. */
  actor?: { userId: string; roles: string[] };
  entityType?: string;
  entityId?: string;
  previousValue?: unknown;
  newValue?: unknown;
  reason?: string;
  result?: 'success' | 'failure';
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

/** Replaces secret-looking fields with "[redacted]" so they never reach the log. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEYS.has(k.toLowerCase().replace(/[_-]/g, ''))
          ? '[redacted]'
          : redactSecrets(v),
      ]),
    );
  }
  return value;
}

/**
 * Writes one audit entry. Pass the transaction (`tx`) of the change being
 * audited, so the change and its entry are committed or rolled back together.
 */
export async function recordAudit(
  db: PgAsyncDatabase<any, any>,
  entry: AuditEntry,
): Promise<void> {
  await db.insert(auditLogs).values({
    actorUserId: entry.actor?.userId ?? null,
    actorRoles: entry.actor?.roles ?? null,
    actorType: entry.actor ? 'user' : 'system',
    action: entry.action,
    module: entry.module,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    previousValue: redactSecrets(entry.previousValue) ?? null,
    newValue: redactSecrets(entry.newValue) ?? null,
    reason: entry.reason ?? null,
    result: entry.result ?? 'success',
    ipAddress: entry.ipAddress?.slice(0, 45) ?? null,
    userAgent: entry.userAgent?.slice(0, 1000) ?? null,
    requestId: entry.requestId ?? null,
    metadata:
      (redactSecrets(entry.metadata) as Record<string, unknown>) ?? null,
  });
}
