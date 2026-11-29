import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { asc } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import { permissions, type Permission } from '../database/schema.js';

@Injectable()
export class PermissionsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  list(): Promise<Permission[]> {
    return this.db
      .select()
      .from(permissions)
      .orderBy(asc(permissions.module), asc(permissions.action));
  }
}
