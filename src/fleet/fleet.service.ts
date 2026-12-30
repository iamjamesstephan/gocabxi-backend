import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { UserPermissionsService } from '../access/user-permissions.service.js';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  cities,
  drivers,
  driverVehicles,
  fleetStatusHistory,
  roles,
  userRoles,
  users,
  vehicleCategories,
  vehicles,
  vendors,
  vendorVehicleCategories,
  type Driver,
  type Vehicle,
} from '../database/schema.js';
import { istDate } from '../quotes/trip-days.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import { FilesService } from '../files/files.service.js';
import { VendorsService } from '../vendors/vendors.service.js';
import {
  canFleetTransition,
  compliance,
  maskId,
  normalizeLicense,
  normalizeRegistration,
  type FleetStatus,
} from './fleet-rules.js';
import type {
  CreateDriverDto,
  CreateVehicleDto,
  UpdateDriverDto,
  UpdateVehicleDto,
} from './fleet.dto.js';

type Tx = PgAsyncDatabase<any, any>;
type Kind = 'driver' | 'vehicle';

/** Changing these sends an approved driver/vehicle back for verification. */
const DRIVER_IDENTITY = [
  'fullName',
  'licenseNumber',
  'licenseCategory',
  'govIdType',
  'govIdNumber',
];
const VEHICLE_IDENTITY = [
  'registrationNumber',
  'vehicleCategoryId',
  'make',
  'model',
  'seatingCapacity',
];

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

const driverCompliance = (d: Driver) =>
  compliance({ license: d.licenseExpiry });
const vehicleCompliance = (v: Vehicle) =>
  compliance({
    insurance: v.insuranceExpiry,
    permit: v.permitExpiry,
    fitness: v.fitnessExpiry,
    puc: v.pucExpiry,
  });

/** Vendors' drivers and vehicles (SRS §14, §16), and their verification by GoCabxi. */
@Injectable()
export class FleetService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly vendorsService: VendorsService,
    private readonly userPermissions: UserPermissionsService,
    private readonly files: FilesService,
  ) {}

  // --- Drivers: vendor portal ---------------------------------------------------

  /** Adds a driver (pending verification) with a sign-in account on their mobile. */
  async createDriver(user: AuthUser, body: CreateDriverDto) {
    const vendorId = await this.writableVendor(user);
    const mobile = normalizeMobile(body.mobile);
    if (!mobile) {
      throw new BadRequestException(
        'mobile must include the country code, e.g. +919876543210',
      );
    }
    const values = await this.driverColumns(body);
    const { id, driverUserId } = await this.unique(
      'A driver with this licence number or mobile already exists',
      () =>
        this.db.transaction(async (tx) => {
          const driverUserId = await this.driverAccount(
            tx,
            mobile,
            body.fullName.trim(),
            user.id,
          );
          const [driver] = await tx
            .insert(drivers)
            .values({
              ...(values as typeof drivers.$inferInsert),
              vendorId,
              userId: driverUserId,
              mobile,
              createdBy: user.id,
            })
            .returning({ id: drivers.id });
          await this.history(
            tx,
            'driver',
            driver.id,
            null,
            'pending',
            user.id,
            'Added',
          );
          await recordAudit(tx, {
            action: 'drivers.create',
            module: 'drivers',
            actor: actorOf(user),
            entityType: 'driver',
            entityId: driver.id,
            newValue: {
              vendorId,
              fullName: body.fullName,
              licenseNumber: values.licenseNumber,
            },
          });
          return { id: driver.id, driverUserId };
        }),
    );
    await this.userPermissions.invalidateUser(driverUserId);
    return this.driverForVendor(user, id);
  }

  async listDriversForVendor(user: AuthUser) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const rows = await this.db
      .select()
      .from(drivers)
      .where(eq(drivers.vendorId, vendorId))
      .orderBy(asc(drivers.fullName));
    return this.driverViews(rows, {
      fullIds: this.isVendorAdmin(user, vendorId),
    });
  }

  async driverForVendor(user: AuthUser, id: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const driver = await this.findDriver(id, vendorId);
    return (
      await this.driverViews([driver], {
        fullIds: this.isVendorAdmin(user, vendorId),
      })
    )[0];
  }

  async updateDriver(user: AuthUser, id: string, body: UpdateDriverDto) {
    const vendorId = await this.writableVendor(user);
    await this.unique('A driver with this licence number already exists', () =>
      this.db.transaction(async (tx) => {
        const driver = await this.lockDriver(tx, id, vendorId);
        await this.applyEdit(
          tx,
          'driver',
          driver,
          await this.driverColumns(body),
          DRIVER_IDENTITY,
          user,
        );
      }),
    );
    return this.driverForVendor(user, id);
  }

  /** The vendor stops working with a driver (permanent). */
  async deactivateDriverByVendor(user: AuthUser, id: string, reason?: string) {
    const vendorId = await this.writableVendor(user);
    await this.db.transaction(async (tx) => {
      const driver = await this.lockDriver(tx, id, vendorId);
      await this.move(tx, 'driver', driver, 'deactivated', user, reason);
      await this.endMappings(tx, { driverId: id });
    });
    return this.driverForVendor(user, id);
  }

  // --- Vehicles: vendor portal --------------------------------------------------

  async createVehicle(user: AuthUser, body: CreateVehicleDto) {
    const vendorId = await this.writableVendor(user);
    const values = await this.vehicleColumns(body, vendorId);
    const id = await this.unique(
      'A vehicle with this registration number already exists',
      () =>
        this.db.transaction(async (tx) => {
          const [vehicle] = await tx
            .insert(vehicles)
            .values({
              ...(values as typeof vehicles.$inferInsert),
              vendorId,
              createdBy: user.id,
            })
            .returning({ id: vehicles.id });
          await this.history(
            tx,
            'vehicle',
            vehicle.id,
            null,
            'pending',
            user.id,
            'Added',
          );
          await recordAudit(tx, {
            action: 'vehicles.create',
            module: 'vehicles',
            actor: actorOf(user),
            entityType: 'vehicle',
            entityId: vehicle.id,
            newValue: {
              vendorId,
              registrationNumber: values.registrationNumber,
            },
          });
          return vehicle.id;
        }),
    );
    return this.vehicleForVendor(user, id);
  }

  async listVehiclesForVendor(user: AuthUser) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const rows = await this.db
      .select()
      .from(vehicles)
      .where(eq(vehicles.vendorId, vendorId))
      .orderBy(asc(vehicles.registrationNumber));
    return this.vehicleViews(rows);
  }

  async vehicleForVendor(user: AuthUser, id: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    return (await this.vehicleViews([await this.findVehicle(id, vendorId)]))[0];
  }

  async updateVehicle(user: AuthUser, id: string, body: UpdateVehicleDto) {
    const vendorId = await this.writableVendor(user);
    const values = await this.vehicleColumns(body, vendorId);
    if (body.inMaintenance !== undefined)
      values.inMaintenance = body.inMaintenance;
    await this.unique(
      'A vehicle with this registration number already exists',
      () =>
        this.db.transaction(async (tx) => {
          const vehicle = await this.lockVehicle(tx, id, vendorId);
          await this.applyEdit(
            tx,
            'vehicle',
            vehicle,
            values,
            VEHICLE_IDENTITY,
            user,
          );
        }),
    );
    return this.vehicleForVendor(user, id);
  }

  async deactivateVehicleByVendor(user: AuthUser, id: string, reason?: string) {
    const vendorId = await this.writableVendor(user);
    await this.db.transaction(async (tx) => {
      const vehicle = await this.lockVehicle(tx, id, vendorId);
      await this.move(tx, 'vehicle', vehicle, 'deactivated', user, reason);
      await this.endMappings(tx, { vehicleId: id });
    });
    return this.vehicleForVendor(user, id);
  }

  // --- Driver ↔ vehicle mapping ---------------------------------------------------

  /** Lets an approved driver drive an approved vehicle of the same vendor. */
  async mapVehicle(user: AuthUser, driverId: string, vehicleId: string) {
    const vendorId = await this.writableVendor(user);
    await this.db.transaction(async (tx) => {
      const driver = await this.lockDriver(tx, driverId, vendorId);
      const vehicle = await this.lockVehicle(tx, vehicleId, vendorId);
      if (driver.status !== 'active' || vehicle.status !== 'active') {
        throw new ConflictException(
          'Only approved drivers and vehicles can be mapped',
        );
      }
      const [existing] = await tx
        .select({ id: driverVehicles.id })
        .from(driverVehicles)
        .where(
          and(
            eq(driverVehicles.driverId, driverId),
            eq(driverVehicles.vehicleId, vehicleId),
            isNull(driverVehicles.endedAt),
          ),
        );
      if (existing) return;
      await tx
        .insert(driverVehicles)
        .values({ driverId, vehicleId, createdBy: user.id });
      await recordAudit(tx, {
        action: 'drivers.edit',
        module: 'drivers',
        actor: actorOf(user),
        entityType: 'driver',
        entityId: driverId,
        newValue: { mappedVehicleId: vehicleId },
      });
    });
    return this.driverForVendor(user, driverId);
  }

  async unmapVehicle(user: AuthUser, driverId: string, vehicleId: string) {
    const vendorId = await this.writableVendor(user);
    await this.db.transaction(async (tx) => {
      await this.lockDriver(tx, driverId, vendorId);
      const ended = await this.endMappings(tx, { driverId, vehicleId });
      if (ended === 0)
        throw new NotFoundException(
          'That vehicle is not mapped to this driver',
        );
      await recordAudit(tx, {
        action: 'drivers.edit',
        module: 'drivers',
        actor: actorOf(user),
        entityType: 'driver',
        entityId: driverId,
        newValue: { unmappedVehicleId: vehicleId },
      });
    });
    return this.driverForVendor(user, driverId);
  }

  // --- Driver app -------------------------------------------------------------------

  /** The signed-in driver's own record, vendor and vehicles. */
  async driverProfile(user: AuthUser) {
    const [driver] = await this.db
      .select()
      .from(drivers)
      .where(eq(drivers.userId, user.id));
    if (!driver)
      throw new NotFoundException('You are not registered as a driver');
    const [vendor] = await this.db
      .select({
        id: vendors.id,
        displayName: vendors.displayName,
        code: vendors.code,
      })
      .from(vendors)
      .where(eq(vendors.id, driver.vendorId));
    const [view] = await this.driverViews([driver], { fullIds: true });
    return { ...view, vendor };
  }

  // --- Admin ----------------------------------------------------------------------

  /** `expiringWithinDays` lists drivers/vehicles with a document expiring by then (or expired). */
  async adminList(
    kind: Kind,
    filter: { status?: string; vendorId?: string; expiringWithinDays?: number },
    viewer: AuthUser,
  ) {
    const until = filter.expiringWithinDays
      ? istDate(new Date(Date.now() + filter.expiringWithinDays * 86_400_000))
      : undefined;
    if (kind === 'driver') {
      const rows = await this.db
        .select()
        .from(drivers)
        .where(
          and(
            filter.status
              ? eq(drivers.status, filter.status as FleetStatus)
              : undefined,
            filter.vendorId ? eq(drivers.vendorId, filter.vendorId) : undefined,
            until ? lte(drivers.licenseExpiry, until) : undefined,
          ),
        )
        .orderBy(desc(drivers.updatedAt))
        .limit(200);
      return this.driverViews(rows, { fullIds: await this.canSeeIds(viewer) });
    }
    const rows = await this.db
      .select()
      .from(vehicles)
      .where(
        and(
          filter.status
            ? eq(vehicles.status, filter.status as FleetStatus)
            : undefined,
          filter.vendorId ? eq(vehicles.vendorId, filter.vendorId) : undefined,
          until
            ? or(
                lte(vehicles.insuranceExpiry, until),
                lte(vehicles.permitExpiry, until),
                lte(vehicles.fitnessExpiry, until),
                lte(vehicles.pucExpiry, until),
              )
            : undefined,
        ),
      )
      .orderBy(desc(vehicles.updatedAt))
      .limit(200);
    return this.vehicleViews(rows);
  }

  async adminGet(kind: Kind, id: string, viewer: AuthUser) {
    const view =
      kind === 'driver'
        ? (
            await this.driverViews([await this.findDriver(id)], {
              fullIds: await this.canSeeIds(viewer),
            })
          )[0]
        : (await this.vehicleViews([await this.findVehicle(id)]))[0];
    const history = await this.db
      .select()
      .from(fleetStatusHistory)
      .where(
        and(
          eq(fleetStatusHistory.entityType, kind),
          eq(fleetStatusHistory.entityId, id),
        ),
      )
      .orderBy(asc(fleetStatusHistory.createdAt));
    return {
      ...view,
      history: history.map((h) => ({
        from: h.fromStatus,
        to: h.toStatus,
        actorUserId: h.actorUserId,
        reason: h.reason,
        at: h.createdAt,
      })),
    };
  }

  /**
   * GoCabxi verification (DRV-MGT-007/008, FLT-006). Approval needs documents
   * that have not expired and a vendor that is not deactivated.
   */
  async adminChangeStatus(
    kind: Kind,
    id: string,
    to: FleetStatus,
    user: AuthUser,
    reason?: string,
  ) {
    await this.db.transaction(async (tx) => {
      const row =
        kind === 'driver'
          ? await this.lockDriver(tx, id)
          : await this.lockVehicle(tx, id);
      if (to === 'active') {
        const check =
          kind === 'driver'
            ? driverCompliance(row as Driver)
            : vehicleCompliance(row as Vehicle);
        if (!check.ok) {
          throw new ConflictException(
            `Expired: ${check.expired.join(', ')}. Update it before approving.`,
          );
        }
        const [vendor] = await tx
          .select({ status: vendors.status })
          .from(vendors)
          .where(eq(vendors.id, row.vendorId));
        if (vendor.status === 'deactivated') {
          throw new ConflictException('The vendor is deactivated');
        }
      }
      await this.move(tx, kind, row, to, user, reason);
      if (to === 'suspended' || to === 'deactivated') {
        await this.endMappings(
          tx,
          kind === 'driver' ? { driverId: id } : { vehicleId: id },
        );
      }
    });
    return this.adminGet(kind, id, user);
  }

  // --- Helpers ----------------------------------------------------------------------

  /** The user's vendor, if they may change its fleet (not when it is deactivated). */
  private async writableVendor(user: AuthUser): Promise<string> {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const [vendor] = await this.db
      .select({ status: vendors.status })
      .from(vendors)
      .where(eq(vendors.id, vendorId));
    if (!vendor || vendor.status === 'deactivated') {
      throw new ConflictException('This vendor is deactivated');
    }
    return vendorId;
  }

  private isVendorAdmin(user: AuthUser, vendorId: string) {
    return user.roles.some(
      (r) => r.key === 'vendor_admin' && r.vendorId === vendorId,
    );
  }

  /** Full government ID numbers: Super Admin and staff who verify drivers. */
  private async canSeeIds(viewer: AuthUser) {
    return (
      viewer.roles.some((r) => r.key === 'super_admin') ||
      this.userPermissions.has(viewer.id, 'drivers.approve')
    );
  }

  /**
   * Saves an edit. A change to identity fields sends an approved or rejected
   * record back to `pending`; renewing expiry dates does not.
   */
  private async applyEdit(
    tx: Tx,
    kind: Kind,
    row: Driver | Vehicle,
    values: Record<string, unknown>,
    identity: string[],
    user: AuthUser,
  ) {
    if (row.status === 'deactivated') {
      throw new ConflictException(`A deactivated ${kind} cannot be changed`);
    }
    const before = row as Record<string, unknown>;
    const changed = Object.keys(values).filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(values[k]),
    );
    if (changed.length === 0) return;
    const table = kind === 'driver' ? drivers : vehicles;
    await tx.update(table).set(values).where(eq(table.id, row.id));
    const reverify =
      (row.status === 'active' && changed.some((k) => identity.includes(k))) ||
      row.status === 'rejected';
    if (reverify) {
      await this.move(
        tx,
        kind,
        { ...row },
        'pending',
        user,
        'Details changed: needs verification',
      );
      if (kind === 'driver') await this.endMappings(tx, { driverId: row.id });
      else await this.endMappings(tx, { vehicleId: row.id });
    }
    await recordAudit(tx, {
      action: `${kind}s.edit`,
      module: kind === 'driver' ? 'drivers' : 'vehicles',
      actor: actorOf(user),
      entityType: kind,
      entityId: row.id,
      previousValue: Object.fromEntries(
        changed.map((k) => [
          k,
          kind === 'driver' && k === 'govIdNumber'
            ? maskId(before[k] as string)
            : before[k],
        ]),
      ),
      newValue: Object.fromEntries(
        changed.map((k) => [
          k,
          kind === 'driver' && k === 'govIdNumber'
            ? maskId(values[k] as string)
            : values[k],
        ]),
      ),
    });
  }

  private async move(
    tx: Tx,
    kind: Kind,
    row: Driver | Vehicle,
    to: FleetStatus,
    user: AuthUser,
    reason?: string,
  ) {
    if (!canFleetTransition(row.status, to)) {
      throw new ConflictException(
        `A ${row.status} ${kind} cannot become ${to}`,
      );
    }
    const text = reason?.trim() || null;
    if (['rejected', 'suspended', 'deactivated'].includes(to) && !text) {
      throw new BadRequestException('A reason is required for this change');
    }
    const table = kind === 'driver' ? drivers : vehicles;
    await tx
      .update(table)
      .set({
        status: to,
        statusReason: ['rejected', 'suspended', 'deactivated'].includes(to)
          ? text
          : null,
        ...(to === 'active' && row.status === 'pending'
          ? { verifiedAt: new Date() }
          : {}),
        ...(kind === 'driver' && to !== 'active'
          ? { availability: 'offline' as const }
          : {}),
      })
      .where(eq(table.id, row.id));
    await this.history(tx, kind, row.id, row.status, to, user.id, text);
    const module = kind === 'driver' ? 'drivers' : 'vehicles';
    await recordAudit(tx, {
      action:
        to === 'active'
          ? `${module}.approve`
          : to === 'rejected'
            ? `${module}.reject`
            : to === 'suspended' || to === 'deactivated'
              ? `${module}.delete`
              : `${module}.edit`,
      module,
      actor: actorOf(user),
      entityType: kind,
      entityId: row.id,
      previousValue: { status: row.status },
      newValue: { status: to },
      reason: text ?? undefined,
    });
  }

  private async endMappings(
    tx: Tx,
    where: { driverId?: string; vehicleId?: string },
  ) {
    const ended = await tx
      .update(driverVehicles)
      .set({ endedAt: new Date() })
      .where(
        and(
          isNull(driverVehicles.endedAt),
          where.driverId
            ? eq(driverVehicles.driverId, where.driverId)
            : undefined,
          where.vehicleId
            ? eq(driverVehicles.vehicleId, where.vehicleId)
            : undefined,
        ),
      )
      .returning({ id: driverVehicles.id });
    return ended.length;
  }

  /** The user who signs in as this driver: found or created, with the driver role. */
  private async driverAccount(
    tx: Tx,
    mobile: string,
    name: string,
    createdBy: string,
  ) {
    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.mobile, mobile), isNull(users.deletedAt)));
    let userId = existing?.id;
    if (userId) {
      const held = await tx
        .select({ key: roles.key, scope: roles.scope })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(eq(userRoles.userId, userId));
      if (held.some((r) => r.scope === 'platform')) {
        throw new BadRequestException(
          'That mobile belongs to a GoCabxi staff account',
        );
      }
      if (held.some((r) => r.key === 'driver')) {
        throw new ConflictException(
          'That mobile is already registered as a driver',
        );
      }
    } else {
      [{ id: userId }] = await tx
        .insert(users)
        .values({ fullName: name, mobile, createdBy })
        .returning({ id: users.id });
    }
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'driver'), isNull(roles.vendorId)));
    await tx
      .insert(userRoles)
      .values({ userId: userId!, roleId: role.id, createdBy });
    return userId!;
  }

  private async driverColumns(body: UpdateDriverDto) {
    const out: Record<string, unknown> = {};
    const plain = [
      'gender',
      'dateOfBirth',
      'govIdType',
      'licenseCategory',
      'licenseIssueDate',
      'licenseExpiry',
    ] as const;
    for (const k of plain) if (body[k] !== undefined) out[k] = body[k];
    for (const k of ['fullName', 'address', 'emergencyContactName'] as const) {
      if (body[k] !== undefined) out[k] = body[k]!.trim();
    }
    if (body.email !== undefined) {
      const email = normalizeEmail(body.email);
      if (!email) throw new BadRequestException('email is not valid');
      out.email = email;
    }
    if (body.emergencyContactMobile !== undefined) {
      const m = normalizeMobile(body.emergencyContactMobile);
      if (!m)
        throw new BadRequestException(
          'emergencyContactMobile must include the country code',
        );
      out.emergencyContactMobile = m;
    }
    if (body.govIdNumber !== undefined) {
      out.govIdNumber = body.govIdNumber.toUpperCase().replace(/\s/g, '');
    }
    if (body.licenseNumber !== undefined)
      out.licenseNumber = normalizeLicense(body.licenseNumber);
    if (body.cityId !== undefined) {
      const [city] = await this.db
        .select({ id: cities.id })
        .from(cities)
        .where(eq(cities.id, body.cityId));
      if (!city) throw new BadRequestException('cityId not found');
      out.cityId = body.cityId;
    }
    if (
      out.licenseIssueDate &&
      out.licenseExpiry &&
      out.licenseIssueDate >= out.licenseExpiry
    ) {
      throw new BadRequestException(
        'licenseExpiry must be after licenseIssueDate',
      );
    }
    return out as Partial<typeof drivers.$inferInsert> & {
      licenseNumber?: string;
    };
  }

  private async vehicleColumns(body: UpdateVehicleDto, vendorId: string) {
    const out: Record<string, unknown> = {};
    const plain = [
      'fuelType',
      'seatingCapacity',
      'manufacturingYear',
      'hasAc',
      'insuranceExpiry',
      'permitExpiry',
      'fitnessExpiry',
      'pucExpiry',
    ] as const;
    for (const k of plain) if (body[k] !== undefined) out[k] = body[k];
    for (const k of ['make', 'model', 'color'] as const) {
      if (body[k] !== undefined) out[k] = body[k]!.trim();
    }
    if (body.registrationNumber !== undefined) {
      const reg = normalizeRegistration(body.registrationNumber);
      if (!reg) {
        throw new BadRequestException(
          'registrationNumber must be like TN 01 AB 1234 or 22 BH 1234 AA',
        );
      }
      out.registrationNumber = reg;
    }
    if (body.vehicleCategoryId !== undefined) {
      const [offered] = await this.db
        .select({ id: vendorVehicleCategories.vehicleCategoryId })
        .from(vendorVehicleCategories)
        .innerJoin(
          vehicleCategories,
          eq(vehicleCategories.id, vendorVehicleCategories.vehicleCategoryId),
        )
        .where(
          and(
            eq(vendorVehicleCategories.vendorId, vendorId),
            eq(
              vendorVehicleCategories.vehicleCategoryId,
              body.vehicleCategoryId,
            ),
          ),
        );
      if (!offered) {
        throw new BadRequestException(
          "vehicleCategoryId must be one of the vendor's vehicle categories",
        );
      }
      out.vehicleCategoryId = body.vehicleCategoryId;
    }
    return out as Partial<typeof vehicles.$inferInsert> & {
      registrationNumber?: string;
    };
  }

  private async driverViews(rows: Driver[], opts: { fullIds: boolean }) {
    const mapped = await this.mappingsFor(
      'driver',
      rows.map((r) => r.id),
    );
    // The driver's photo is their account photo.
    const photos = new Map<string, string | null>();
    if (rows.length > 0) {
      const keys = await this.db
        .select({ id: users.id, key: users.photoKey })
        .from(users)
        .where(
          inArray(
            users.id,
            rows.map((r) => r.userId),
          ),
        );
      for (const k of keys) photos.set(k.id, await this.files.photoUrl(k.key));
    }
    return rows.map((d) => ({
      id: d.id,
      vendorId: d.vendorId,
      userId: d.userId,
      fullName: d.fullName,
      photoUrl: photos.get(d.userId) ?? null,
      mobile: d.mobile,
      email: d.email,
      dateOfBirth: d.dateOfBirth,
      gender: d.gender,
      address: d.address,
      cityId: d.cityId,
      emergencyContactName: d.emergencyContactName,
      emergencyContactMobile: d.emergencyContactMobile,
      govIdType: d.govIdType,
      govIdNumber: opts.fullIds ? d.govIdNumber : maskId(d.govIdNumber),
      licenseNumber: d.licenseNumber,
      licenseCategory: d.licenseCategory,
      licenseIssueDate: d.licenseIssueDate,
      licenseExpiry: d.licenseExpiry,
      status: d.status,
      statusReason: d.statusReason,
      availability: d.availability,
      assignable: d.status === 'active' && driverCompliance(d).ok,
      compliance: driverCompliance(d),
      vehicles: mapped.get(d.id) ?? [],
      verifiedAt: d.verifiedAt,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    }));
  }

  private async vehicleViews(rows: Vehicle[]) {
    const mapped = await this.mappingsFor(
      'vehicle',
      rows.map((r) => r.id),
    );
    const photos = await Promise.all(
      rows.map((v) => this.files.photoUrl(v.photoKey)),
    );
    return rows.map((v, i) => ({
      id: v.id,
      vendorId: v.vendorId,
      registrationNumber: v.registrationNumber,
      make: v.make,
      model: v.model,
      vehicleCategoryId: v.vehicleCategoryId,
      fuelType: v.fuelType,
      seatingCapacity: v.seatingCapacity,
      manufacturingYear: v.manufacturingYear,
      color: v.color,
      photoUrl: photos[i],
      hasAc: v.hasAc,
      insuranceExpiry: v.insuranceExpiry,
      permitExpiry: v.permitExpiry,
      fitnessExpiry: v.fitnessExpiry,
      pucExpiry: v.pucExpiry,
      status: v.status,
      statusReason: v.statusReason,
      inMaintenance: v.inMaintenance,
      assignable:
        v.status === 'active' && !v.inMaintenance && vehicleCompliance(v).ok,
      compliance: vehicleCompliance(v),
      drivers: mapped.get(v.id) ?? [],
      verifiedAt: v.verifiedAt,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    }));
  }

  /** Current mappings: for drivers their vehicles, for vehicles their drivers. */
  private async mappingsFor(kind: Kind, ids: string[]) {
    const out = new Map<string, Record<string, unknown>[]>();
    if (ids.length === 0) return out;
    const rows = await this.db
      .select({
        driverId: driverVehicles.driverId,
        vehicleId: driverVehicles.vehicleId,
        since: driverVehicles.startedAt,
        registrationNumber: vehicles.registrationNumber,
        driverName: drivers.fullName,
      })
      .from(driverVehicles)
      .innerJoin(vehicles, eq(vehicles.id, driverVehicles.vehicleId))
      .innerJoin(drivers, eq(drivers.id, driverVehicles.driverId))
      .where(
        and(
          isNull(driverVehicles.endedAt),
          kind === 'driver'
            ? inArray(driverVehicles.driverId, ids)
            : inArray(driverVehicles.vehicleId, ids),
        ),
      );
    for (const r of rows) {
      const key = kind === 'driver' ? r.driverId : r.vehicleId;
      const item =
        kind === 'driver'
          ? {
              vehicleId: r.vehicleId,
              registrationNumber: r.registrationNumber,
              since: r.since,
            }
          : { driverId: r.driverId, fullName: r.driverName, since: r.since };
      out.set(key, [...(out.get(key) ?? []), item]);
    }
    return out;
  }

  private async findDriver(id: string, vendorId?: string) {
    const [driver] = await this.db
      .select()
      .from(drivers)
      .where(
        and(
          eq(drivers.id, id),
          vendorId ? eq(drivers.vendorId, vendorId) : undefined,
        ),
      );
    if (!driver) throw new NotFoundException('Driver not found');
    return driver;
  }

  private async findVehicle(id: string, vendorId?: string) {
    const [vehicle] = await this.db
      .select()
      .from(vehicles)
      .where(
        and(
          eq(vehicles.id, id),
          vendorId ? eq(vehicles.vendorId, vendorId) : undefined,
        ),
      );
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    return vehicle;
  }

  private async lockDriver(tx: Tx, id: string, vendorId?: string) {
    const [driver] = await tx
      .select()
      .from(drivers)
      .where(
        and(
          eq(drivers.id, id),
          vendorId ? eq(drivers.vendorId, vendorId) : undefined,
        ),
      )
      .for('update');
    if (!driver) throw new NotFoundException('Driver not found');
    return driver;
  }

  private async lockVehicle(tx: Tx, id: string, vendorId?: string) {
    const [vehicle] = await tx
      .select()
      .from(vehicles)
      .where(
        and(
          eq(vehicles.id, id),
          vendorId ? eq(vehicles.vendorId, vendorId) : undefined,
        ),
      )
      .for('update');
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    return vehicle;
  }

  private async history(
    tx: Tx,
    entityType: Kind,
    entityId: string,
    from: FleetStatus | null,
    to: FleetStatus,
    actorUserId: string,
    reason: string | null,
  ) {
    await tx.insert(fleetStatusHistory).values({
      entityType,
      entityId,
      fromStatus: from,
      toStatus: to,
      actorUserId,
      reason,
    });
  }

  private async unique<T>(message: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(message);
      throw error;
    }
  }
}
