import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import type { Database } from '../database/database.module.js';
import { recordAudit, type AuditEntry } from './record-audit.js';

@Injectable()
export class AuditService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /**
   * Records an audited action. Inside a transaction, pass its `tx` so the entry
   * commits only if the change does.
   */
  record(
    entry: AuditEntry,
    tx: PgAsyncDatabase<any, any> = this.db,
  ): Promise<void> {
    return recordAudit(tx, entry);
  }
}
