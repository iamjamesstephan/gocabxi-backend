import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  cities,
  cityServiceTypes,
  serviceTypes,
  vehicleCategories,
  type City,
  type ServiceType,
  type VehicleCategory,
} from '../database/schema.js';
import type {
  CreateCityDto,
  CreateVehicleCategoryDto,
  UpdateCityDto,
  UpdateServiceTypeDto,
  UpdateVehicleCategoryDto,
} from './master-data.dto.js';

type Tx = PgAsyncDatabase<any, any>;
export type CityView = Omit<City, 'createdAt' | 'updatedAt'> & {
  serviceTypes: string[];
};

/**
 * Copies the given keys from a request body: `undefined` is skipped, and so is
 * `null` for columns that can't be null. Strings are trimmed.
 */
function changes<T extends object>(
  body: T,
  keys: { nullable?: (keyof T)[]; required?: (keyof T)[] },
): Record<string, any> {
  const out: Record<string, any> = {};
  for (const key of keys.nullable ?? []) {
    const v = body[key];
    if (v !== undefined)
      out[key as string] = typeof v === 'string' ? v.trim() || null : v;
  }
  for (const key of keys.required ?? []) {
    const v = body[key];
    if (v !== undefined && v !== null)
      out[key as string] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

/** The fields that differ between two versions of a row, for the audit log. */
function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const previous: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (key === 'updatedAt' || key === 'createdAt') continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      previous[key] = before[key];
      next[key] = after[key];
    }
  }
  return { previous, next };
}

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

@Injectable()
export class MasterDataService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // --- Service types --------------------------------------------------------

  listServiceTypes(activeOnly: boolean): Promise<ServiceType[]> {
    return this.db
      .select()
      .from(serviceTypes)
      .where(activeOnly ? eq(serviceTypes.isActive, true) : undefined)
      .orderBy(asc(serviceTypes.sortOrder), asc(serviceTypes.name));
  }

  async updateServiceType(
    key: string,
    body: UpdateServiceTypeDto,
    user: AuthUser,
  ): Promise<ServiceType> {
    const set = changes(body, {
      nullable: ['description'],
      required: ['name', 'minLeadMinutes', 'isActive', 'sortOrder'],
    });
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(serviceTypes)
        .where(eq(serviceTypes.key, key))
        .for('update');
      if (!before)
        throw new NotFoundException(`Service type "${key}" not found`);
      if (Object.keys(set).length === 0) return before;

      const [after] = await tx
        .update(serviceTypes)
        .set(set)
        .where(eq(serviceTypes.id, before.id))
        .returning();
      await this.audit(
        tx,
        user,
        'master_data.edit',
        'service_type',
        after.id,
        before,
        after,
      );
      return after;
    });
  }

  // --- Vehicle categories ---------------------------------------------------

  listVehicleCategories(activeOnly: boolean): Promise<VehicleCategory[]> {
    return this.db
      .select()
      .from(vehicleCategories)
      .where(activeOnly ? eq(vehicleCategories.isActive, true) : undefined)
      .orderBy(asc(vehicleCategories.sortOrder), asc(vehicleCategories.name));
  }

  async getVehicleCategory(id: string): Promise<VehicleCategory> {
    const [row] = await this.db
      .select()
      .from(vehicleCategories)
      .where(eq(vehicleCategories.id, id));
    if (!row) throw new NotFoundException('Vehicle category not found');
    return row;
  }

  async createVehicleCategory(
    body: CreateVehicleCategoryDto,
    user: AuthUser,
  ): Promise<VehicleCategory> {
    const values = changes(body, {
      nullable: ['examples', 'imageUrl'],
      required: [
        'name',
        'seatingCapacity',
        'luggageCapacity',
        'hasAc',
        'fuelTypes',
        'isActive',
        'sortOrder',
      ],
    }) as typeof vehicleCategories.$inferInsert;
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(vehicleCategories)
          .values(values)
          .returning();
        await recordAudit(tx, {
          action: 'master_data.create',
          module: 'master_data',
          actor: actorOf(user),
          entityType: 'vehicle_category',
          entityId: row.id,
          newValue: row,
        });
        return row;
      });
    } catch (error) {
      throw this.duplicate(
        error,
        `A vehicle category named "${body.name.trim()}" exists`,
      );
    }
  }

  async updateVehicleCategory(
    id: string,
    body: UpdateVehicleCategoryDto,
    user: AuthUser,
  ): Promise<VehicleCategory> {
    const set = changes(body, {
      nullable: ['examples', 'imageUrl'],
      required: [
        'name',
        'seatingCapacity',
        'luggageCapacity',
        'hasAc',
        'fuelTypes',
        'isActive',
        'sortOrder',
      ],
    });
    try {
      return await this.db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(vehicleCategories)
          .where(eq(vehicleCategories.id, id))
          .for('update');
        if (!before) throw new NotFoundException('Vehicle category not found');
        if (Object.keys(set).length === 0) return before;

        const [after] = await tx
          .update(vehicleCategories)
          .set(set)
          .where(eq(vehicleCategories.id, id))
          .returning();
        await this.audit(
          tx,
          user,
          'master_data.edit',
          'vehicle_category',
          id,
          before,
          after,
        );
        return after;
      });
    } catch (error) {
      throw this.duplicate(
        error,
        `A vehicle category named "${body.name?.trim()}" exists`,
      );
    }
  }

  // --- Cities ----------------------------------------------------------------

  /**
   * Cities with the keys of the service types they offer. With `activeOnly`
   * (the public list), inactive cities and inactive service types are left out.
   */
  async listCities(
    activeOnly: boolean,
    serviceType?: string,
  ): Promise<CityView[]> {
    const rows = await this.db
      .select()
      .from(cities)
      .where(activeOnly ? eq(cities.isActive, true) : undefined)
      .orderBy(asc(cities.name));
    const offered = await this.serviceKeysByCity(
      this.db,
      rows.map((c) => c.id),
      activeOnly,
    );
    return rows
      .map((c) => this.cityView(c, offered.get(c.id) ?? []))
      .filter((c) => !serviceType || c.serviceTypes.includes(serviceType));
  }

  async getCity(id: string): Promise<CityView> {
    const [row] = await this.db.select().from(cities).where(eq(cities.id, id));
    if (!row) throw new NotFoundException('City not found');
    const offered = await this.serviceKeysByCity(this.db, [id], false);
    return this.cityView(row, offered.get(id) ?? []);
  }

  async createCity(body: CreateCityDto, user: AuthUser): Promise<CityView> {
    const values = changes(body, {
      nullable: ['latitude', 'longitude'],
      required: ['name', 'state', 'countryCode', 'isActive'],
    }) as typeof cities.$inferInsert;
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx.insert(cities).values(values).returning();
        const keys = await this.setCityServices(
          tx,
          row.id,
          body.serviceTypes ?? [],
        );
        const view = this.cityView(row, keys);
        await recordAudit(tx, {
          action: 'master_data.create',
          module: 'master_data',
          actor: actorOf(user),
          entityType: 'city',
          entityId: row.id,
          newValue: view,
        });
        return view;
      });
    } catch (error) {
      throw this.duplicate(
        error,
        `"${body.name.trim()}, ${body.state.trim()}" exists`,
      );
    }
  }

  async updateCity(
    id: string,
    body: UpdateCityDto,
    user: AuthUser,
  ): Promise<CityView> {
    const set = changes(body, {
      nullable: ['latitude', 'longitude'],
      required: ['name', 'state', 'countryCode', 'isActive'],
    });
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(cities)
          .where(eq(cities.id, id))
          .for('update');
        if (!row) throw new NotFoundException('City not found');
        const before = this.cityView(
          row,
          (await this.serviceKeysByCity(tx, [id], false)).get(id) ?? [],
        );

        const [updated] =
          Object.keys(set).length > 0
            ? await tx
                .update(cities)
                .set(set)
                .where(eq(cities.id, id))
                .returning()
            : [row];
        const keys = body.serviceTypes
          ? await this.setCityServices(tx, id, body.serviceTypes)
          : before.serviceTypes;
        const after = this.cityView(updated, keys);
        await this.audit(
          tx,
          user,
          'master_data.edit',
          'city',
          id,
          before,
          after,
        );
        return after;
      });
    } catch (error) {
      throw this.duplicate(error, 'A city with that name and state exists');
    }
  }

  // --- Helpers ---------------------------------------------------------------

  /** Replaces a city's service types; returns their keys in display order. */
  private async setCityServices(tx: Tx, cityId: string, keys: string[]) {
    await tx
      .delete(cityServiceTypes)
      .where(eq(cityServiceTypes.cityId, cityId));
    if (keys.length === 0) return [];
    const types = await tx
      .select({ id: serviceTypes.id, key: serviceTypes.key })
      .from(serviceTypes)
      .where(inArray(serviceTypes.key, keys))
      .orderBy(asc(serviceTypes.sortOrder));
    if (types.length > 0) {
      await tx
        .insert(cityServiceTypes)
        .values(types.map((t) => ({ cityId, serviceTypeId: t.id })));
    }
    return types.map((t) => t.key);
  }

  private async serviceKeysByCity(
    db: Tx,
    cityIds: string[],
    activeOnly: boolean,
  ) {
    const byCity = new Map<string, string[]>();
    if (cityIds.length === 0) return byCity;
    const rows = await db
      .select({ cityId: cityServiceTypes.cityId, key: serviceTypes.key })
      .from(cityServiceTypes)
      .innerJoin(
        serviceTypes,
        eq(serviceTypes.id, cityServiceTypes.serviceTypeId),
      )
      .where(
        and(
          inArray(cityServiceTypes.cityId, cityIds),
          activeOnly ? eq(serviceTypes.isActive, true) : undefined,
        ),
      )
      .orderBy(asc(serviceTypes.sortOrder));
    for (const r of rows) {
      byCity.set(r.cityId, [...(byCity.get(r.cityId) ?? []), r.key]);
    }
    return byCity;
  }

  private cityView(city: City, serviceKeys: string[]): CityView {
    const { createdAt: _c, updatedAt: _u, ...rest } = city;
    return { ...rest, serviceTypes: serviceKeys };
  }

  private async audit(
    tx: Tx,
    user: AuthUser,
    action: string,
    entityType: string,
    entityId: string,
    before: object,
    after: object,
  ) {
    const { previous, next } = diff(
      before as Record<string, unknown>,
      after as Record<string, unknown>,
    );
    if (Object.keys(next).length === 0) return;
    await recordAudit(tx, {
      action,
      module: 'master_data',
      actor: actorOf(user),
      entityType,
      entityId,
      previousValue: previous,
      newValue: next,
    });
  }

  private duplicate(error: unknown, message: string) {
    return isUniqueViolation(error) ? new ConflictException(message) : error;
  }
}
