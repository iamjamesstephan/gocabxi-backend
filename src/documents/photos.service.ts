import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { drivers, users, vehicles } from '../database/schema.js';
import { FilesService, type UploadedBytes } from '../files/files.service.js';
import { VendorsService } from '../vendors/vendors.service.js';

/** Profile photos (users, so drivers too) and vehicle photos. */
@Injectable()
export class PhotosService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly files: FilesService,
    private readonly vendors: VendorsService,
  ) {}

  async myPhoto(user: AuthUser) {
    const [row] = await this.db
      .select({ key: users.photoKey })
      .from(users)
      .where(eq(users.id, user.id));
    if (!row?.key) throw new NotFoundException('No photo yet');
    return this.files.link(row.key, 'photo');
  }

  setMine(user: AuthUser, file?: UploadedBytes) {
    return this.setUserPhoto(user, user.id, file);
  }

  removeMine(user: AuthUser) {
    return this.setUserPhoto(user, user.id, null);
  }

  /** The vendor sets its driver's photo (the driver's own account photo). */
  async setDriverPhoto(user: AuthUser, driverId: string, file?: UploadedBytes) {
    const [driver] = await this.db
      .select({ userId: drivers.userId })
      .from(drivers)
      .where(
        and(
          eq(drivers.id, driverId),
          eq(drivers.vendorId, this.vendors.vendorIdOf(user)),
        ),
      );
    if (!driver) throw new NotFoundException('Driver not found');
    return this.setUserPhoto(user, driver.userId, file);
  }

  async setVehiclePhoto(
    user: AuthUser,
    vehicleId: string,
    file?: UploadedBytes,
  ) {
    const vendorId = this.vendors.vendorIdOf(user);
    const [vehicle] = await this.db
      .select({ id: vehicles.id, key: vehicles.photoKey })
      .from(vehicles)
      .where(and(eq(vehicles.id, vehicleId), eq(vehicles.vendorId, vendorId)));
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    const stored = await this.files.store(
      'photo',
      file,
      `photos/vehicles/${vehicle.id}`,
    );
    try {
      await this.db.transaction(async (tx) => {
        await tx
          .update(vehicles)
          .set({ photoKey: stored.key, updatedAt: new Date() })
          .where(eq(vehicles.id, vehicle.id));
        await recordAudit(tx, {
          action: 'vehicles.photo_changed',
          module: 'vehicles',
          actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
          entityType: 'vehicle',
          entityId: vehicle.id,
        });
      });
    } catch (error) {
      await this.files.remove([stored.key]);
      throw error;
    }
    await this.files.remove([vehicle.key]);
    return this.files.link(stored.key, 'photo');
  }

  private async setUserPhoto(
    actor: AuthUser,
    userId: string,
    file: UploadedBytes | undefined | null,
  ) {
    const [row] = await this.db
      .select({ key: users.photoKey })
      .from(users)
      .where(eq(users.id, userId));
    if (!row) throw new NotFoundException('User not found');
    const stored =
      file === null
        ? null
        : await this.files.store('photo', file, `photos/users/${userId}`);
    try {
      await this.db
        .update(users)
        .set({ photoKey: stored?.key ?? null, updatedAt: new Date() })
        .where(eq(users.id, userId));
    } catch (error) {
      if (stored) await this.files.remove([stored.key]);
      throw error;
    }
    if (row.key !== stored?.key) await this.files.remove([row.key]);
    if (actor.id !== userId)
      await recordAudit(this.db, {
        action: 'drivers.photo_changed',
        module: 'drivers',
        actor: { userId: actor.id, roles: actor.roles.map((r) => r.key) },
        entityType: 'user',
        entityId: userId,
      });
    return stored ? this.files.link(stored.key, 'photo') : { removed: true };
  }
}
