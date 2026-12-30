// Drizzle table definitions. After changing them, run `npm run db:generate`,
// read the generated SQL in ./drizzle and commit it.
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Which kind of account a role belongs to (SRS §5). */
export const roleScope = pgEnum('role_scope', [
  'platform',
  'vendor',
  'driver',
  'customer',
]);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stable machine name, e.g. `super_admin`. Code refers to roles by key. */
    key: varchar('key', { length: 64 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: text('description'),
    scope: roleScope('scope').notNull(),
    /** Set only for a vendor's custom roles; the FK is added with the vendors table. */
    vendorId: uuid('vendor_id').references((): AnyPgColumn => vendors.id, {
      onDelete: 'restrict',
    }),
    /** Built-in roles are seeded by the app and cannot be deleted. */
    isSystem: boolean('is_system').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    // System roles: key is unique platform-wide.
    uniqueIndex('roles_key_system_unique')
      .on(t.key)
      .where(sql`${t.vendorId} is null`),
    // Custom vendor roles: key is unique within one vendor.
    uniqueIndex('roles_vendor_key_unique')
      .on(t.vendorId, t.key)
      .where(sql`${t.vendorId} is not null`),
  ],
);

export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;

/** One row per `<module>.<action>` in src/permissions/permission-catalog.ts. */
export const permissions = pgTable(
  'permissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. `bookings.view`. Code refers to permissions by key. */
    key: varchar('key', { length: 100 }).notNull().unique(),
    module: varchar('module', { length: 50 }).notNull(),
    action: varchar('action', { length: 50 }).notNull(),
    description: text('description'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('permissions_module_action_unique').on(t.module, t.action),
  ],
);

export type Permission = typeof permissions.$inferSelect;

/** Which role has which permission. Super Admin edits these rows. */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.permissionId] }),
    // The primary key covers lookups by role; this covers "who has permission X".
    index('role_permissions_permission_idx').on(t.permissionId),
  ],
);

/** Account state. Only `active` users can sign in or be assigned work. */
export const userStatus = pgEnum('user_status', [
  'active',
  'inactive',
  'suspended',
]);

/**
 * One sign-in identity per person: staff, vendor users, drivers and customers
 * (SRS §29 `users`). Profile data specific to drivers, customers or vendors
 * goes in their own tables, linked by `user_id`.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fullName: varchar('full_name', { length: 150 }).notNull(),
    /** E.164, e.g. `+919876543210`. Used for OTP sign-in. */
    mobile: varchar('mobile', { length: 20 }).notNull(),
    /** Stored lower-case. */
    email: varchar('email', { length: 255 }),
    /** scrypt hash; set only for accounts that sign in with a password (staff). */
    passwordHash: text('password_hash'),
    status: userStatus('status').notNull().default('active'),
    /** Internal staff only (Super Admin UI §24). */
    department: varchar('department', { length: 100 }),
    /** Profile photo in file storage (private; shown through signed links). */
    photoKey: varchar('photo_key', { length: 200 }),
    mobileVerifiedAt: timestamp('mobile_verified_at', { withTimezone: true }),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
    /** Soft delete: the row stays for audit; mobile and email become free again. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('users_mobile_unique')
      .on(t.mobile)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex('users_email_unique')
      .on(t.email)
      .where(sql`${t.deletedAt} is null and ${t.email} is not null`),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

/**
 * Roles held by a user. `vendor_id` ties a vendor-scoped role (Vendor Admin,
 * Vendor Dispatcher, custom vendor roles) to one vendor, so the user only sees
 * that vendor's data (SRS §5.1). Platform, driver and customer roles leave it
 * null. The FK to vendors is added with the vendors table.
 */
export const userRoles = pgTable(
  'user_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    vendorId: uuid('vendor_id').references((): AnyPgColumn => vendors.id, {
      onDelete: 'restrict',
    }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('user_roles_user_role_unique')
      .on(t.userId, t.roleId)
      .where(sql`${t.vendorId} is null`),
    uniqueIndex('user_roles_user_role_vendor_unique')
      .on(t.userId, t.roleId, t.vendorId)
      .where(sql`${t.vendorId} is not null`),
    index('user_roles_role_idx').on(t.roleId),
    index('user_roles_vendor_idx').on(t.vendorId),
  ],
);

export const auditResult = pgEnum('audit_result', ['success', 'failure']);

/**
 * Append-only record of privileged and financial actions (SRS OPS-001..004,
 * SEC-009, BR-020; Super Admin UI §29). A database trigger rejects UPDATE and
 * DELETE. `actor_user_id` has no foreign key on purpose: entries must outlive
 * the users they mention, and an FK action would have to update this table.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null for actions taken by the system itself (see `actor_type`). */
    actorUserId: uuid('actor_user_id'),
    /** Role keys the actor held at the time, e.g. `{super_admin}`. */
    actorRoles: text('actor_roles').array(),
    actorType: varchar('actor_type', { length: 20 }).notNull().default('user'),
    /** `<module>.<verb>`, e.g. `users.create`, `vendors.approve`, `auth.login`. */
    action: varchar('action', { length: 100 }).notNull(),
    /** Same module names as permissions, plus `auth`. */
    module: varchar('module', { length: 50 }).notNull(),
    entityType: varchar('entity_type', { length: 50 }),
    entityId: varchar('entity_id', { length: 100 }),
    previousValue: jsonb('previous_value'),
    newValue: jsonb('new_value'),
    /** Required by the app for overrides, reassignments and adjustments. */
    reason: text('reason'),
    result: auditResult('result').notNull().default('success'),
    ipAddress: varchar('ip_address', { length: 45 }),
    userAgent: text('user_agent'),
    requestId: varchar('request_id', { length: 100 }),
    metadata: jsonb('metadata'),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('audit_logs_occurred_at_idx').on(t.occurredAt),
    index('audit_logs_actor_idx').on(t.actorUserId, t.occurredAt),
    index('audit_logs_entity_idx').on(t.entityType, t.entityId),
    index('audit_logs_module_action_idx').on(t.module, t.action, t.occurredAt),
  ],
);

export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;

/**
 * Refresh tokens for @nestjs/authentication's TokenService. `id` is the
 * SHA-256 of the token (the token itself is never stored). Rows of one sign-in
 * share `family_id`; reusing a spent token revokes the family.
 * `user_id` is text with no FK: the store contract works with any user id.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: text('id').primaryKey(),
    familyId: text('family_id').notNull(),
    userId: text('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    familyExpiresAt: timestamp('family_expires_at', {
      withTimezone: true,
    }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    claims: jsonb('claims'),
  },
  (t) => [
    index('refresh_tokens_family_idx').on(t.familyId),
    index('refresh_tokens_user_idx').on(t.userId),
    index('refresh_tokens_family_expires_idx').on(t.familyExpiresAt),
  ],
);

/** Revoked refresh-token families; covers tokens of the family saved later too. */
export const revokedRefreshTokenFamilies = pgTable(
  'revoked_refresh_token_families',
  {
    familyId: text('family_id').primaryKey(),
    revokedAt: timestamp('revoked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When the row can be deleted: the family can't be used past this anyway. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('revoked_families_expires_idx').on(t.expiresAt)],
);

// ---------------------------------------------------------------------------
// Master data (SRS §24; Super Admin UI §11-13)
// ---------------------------------------------------------------------------

/**
 * The services the platform sells. Seeded by the app (each type has its own
 * booking and pricing logic); admins edit names, rules and availability.
 */
export const serviceTypes = pgTable('service_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** `one_way`, `round_trip`, `airport`, `local_rental`. Code refers to keys. */
  key: varchar('key', { length: 50 }).notNull().unique(),
  name: varchar('name', { length: 100 }).notNull(),
  description: text('description'),
  /** How far ahead of pickup a booking must be made, in minutes. */
  minLeadMinutes: integer('min_lead_minutes').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
});

export type ServiceType = typeof serviceTypes.$inferSelect;

/** Sedan, SUV, Crysta, Traveller… Fares live in pricing rules, not here. */
export const vehicleCategories = pgTable(
  'vehicle_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    /** Example models shown to customers, e.g. "Swift Dzire, Toyota Etios". */
    examples: text('examples'),
    seatingCapacity: integer('seating_capacity').notNull(),
    luggageCapacity: integer('luggage_capacity').notNull().default(0),
    hasAc: boolean('has_ac').notNull().default(true),
    /** e.g. `{petrol,diesel,cng,electric}`. */
    fuelTypes: text('fuel_types')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    imageUrl: text('image_url'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('vehicle_categories_name_unique').on(sql`lower(${t.name})`),
    check('vehicle_categories_seating_positive', sql`${t.seatingCapacity} > 0`),
    check(
      'vehicle_categories_luggage_non_negative',
      sql`${t.luggageCapacity} >= 0`,
    ),
  ],
);

export type VehicleCategory = typeof vehicleCategories.$inferSelect;

/** Cities the platform operates in. */
export const cities = pgTable(
  'cities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    state: varchar('state', { length: 100 }).notNull(),
    /** ISO 3166-1 alpha-2. */
    countryCode: varchar('country_code', { length: 2 }).notNull().default('IN'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('cities_name_state_unique').on(
      sql`lower(${t.name})`,
      sql`lower(${t.state})`,
      t.countryCode,
    ),
    check(
      'cities_latitude_range',
      sql`${t.latitude} is null or ${t.latitude} between -90 and 90`,
    ),
    check(
      'cities_longitude_range',
      sql`${t.longitude} is null or ${t.longitude} between -180 and 180`,
    ),
  ],
);

export type City = typeof cities.$inferSelect;

/** Which service types each city offers (e.g. airport transfers in Chennai). */
export const cityServiceTypes = pgTable(
  'city_service_types',
  {
    cityId: uuid('city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'cascade' }),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.cityId, t.serviceTypeId] }),
    index('city_service_types_service_idx').on(t.serviceTypeId),
  ],
);

// ---------------------------------------------------------------------------
// Pricing (SRS §11; Super Admin UI §14). Money is integer paise (₹1 = 100).
// ---------------------------------------------------------------------------

/**
 * How the trip part of a fare is calculated:
 * - `per_km`: base fare + (billable km − included km) × per-km rate.
 *   Billable km is at least `min_km_per_day` × days (outstation round trips).
 * - `fixed`: a flat fare (airport transfers, fixed routes), with extra-km
 *   charging past `included_km` when set.
 * - `package`: local rental, e.g. 8 hours / 80 km, with extra-km and
 *   extra-hour rates.
 */
export const pricingMethod = pgEnum('pricing_method', [
  'per_km',
  'fixed',
  'package',
]);

/** Driver allowance shown as "Included", "₹150" (charged per day) or "Excluded". */
export const driverAllowanceMode = pgEnum('driver_allowance_mode', [
  'included',
  'charged',
  'excluded',
]);

/**
 * Toll, parking and permit charges: `included` adds the configured estimate to
 * the fare; `excluded` means the customer pays them directly; `actual` means
 * they are billed after the trip from receipts.
 */
export const chargePolicy = pgEnum('charge_policy', [
  'included',
  'excluded',
  'actual',
]);

export const pricingRules = pgTable(
  'pricing_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 150 }).notNull(),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
    vehicleCategoryId: uuid('vehicle_category_id')
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: 'restrict' }),
    /** Pickup city; null = default for every city. */
    cityId: uuid('city_id').references(() => cities.id, {
      onDelete: 'restrict',
    }),
    /** Drop city for a fixed route (needs `city_id`); null = any destination. */
    destinationCityId: uuid('destination_city_id').references(() => cities.id, {
      onDelete: 'restrict',
    }),
    /** A company's contract rate (CORP-002); null = the public rate. */
    corporateAccountId: uuid('corporate_account_id').references(
      (): AnyPgColumn => corporateAccounts.id,
      { onDelete: 'restrict' },
    ),
    method: pricingMethod('method').notNull(),

    baseFarePaise: integer('base_fare_paise').notNull().default(0),
    perKmPaise: integer('per_km_paise').notNull().default(0),
    includedKm: integer('included_km').notNull().default(0),
    extraKmPaise: integer('extra_km_paise').notNull().default(0),
    minKmPerDay: integer('min_km_per_day').notNull().default(0),
    packageHours: integer('package_hours'),
    extraHourPaise: integer('extra_hour_paise').notNull().default(0),

    driverAllowanceMode: driverAllowanceMode('driver_allowance_mode')
      .notNull()
      .default('included'),
    /** Per day, when charged. */
    driverAllowancePaise: integer('driver_allowance_paise')
      .notNull()
      .default(0),

    nightChargePaise: integer('night_charge_paise').notNull().default(0),
    /** Night window in local time (IST); may cross midnight. Null = platform setting. */
    nightStart: time('night_start'),
    nightEnd: time('night_end'),

    /** Shown in the quote; charged after the trip. */
    waitingFreeMinutes: integer('waiting_free_minutes').notNull().default(0),
    waitingPerMinutePaise: integer('waiting_per_minute_paise')
      .notNull()
      .default(0),

    tollPolicy: chargePolicy('toll_policy').notNull().default('excluded'),
    tollPaise: integer('toll_paise').notNull().default(0),
    parkingPolicy: chargePolicy('parking_policy').notNull().default('excluded'),
    parkingPaise: integer('parking_paise').notNull().default(0),
    permitPolicy: chargePolicy('permit_policy').notNull().default('excluded'),
    permitPaise: integer('permit_paise').notNull().default(0),

    minimumFarePaise: integer('minimum_fare_paise').notNull().default(0),
    /** GST in basis points (500 = 5%). Null = the platform GST setting. */
    taxRateBp: integer('tax_rate_bp'),

    effectiveFrom: timestamp('effective_from', { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('pricing_rules_lookup_idx').on(
      t.serviceTypeId,
      t.vehicleCategoryId,
      t.cityId,
      t.destinationCityId,
    ),
    check(
      'pricing_rules_amounts_non_negative',
      sql`${t.baseFarePaise} >= 0 and ${t.perKmPaise} >= 0 and ${t.includedKm} >= 0
        and ${t.extraKmPaise} >= 0 and ${t.minKmPerDay} >= 0 and ${t.extraHourPaise} >= 0
        and ${t.driverAllowancePaise} >= 0 and ${t.nightChargePaise} >= 0
        and ${t.waitingFreeMinutes} >= 0 and ${t.waitingPerMinutePaise} >= 0
        and ${t.tollPaise} >= 0 and ${t.parkingPaise} >= 0 and ${t.permitPaise} >= 0
        and ${t.minimumFarePaise} >= 0`,
    ),
    check(
      'pricing_rules_tax_rate_range',
      sql`${t.taxRateBp} is null or ${t.taxRateBp} between 0 and 10000`,
    ),
    check(
      'pricing_rules_destination_needs_city',
      sql`${t.destinationCityId} is null or ${t.cityId} is not null`,
    ),
    check(
      'pricing_rules_effective_order',
      sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`,
    ),
    check(
      'pricing_rules_package_hours',
      sql`${t.method} <> 'package' or (${t.packageHours} is not null and ${t.packageHours} > 0)`,
    ),
  ],
);

export type PricingRule = typeof pricingRules.$inferSelect;
export type NewPricingRule = typeof pricingRules.$inferInsert;

/**
 * Platform-wide settings Super Admin can change (e.g. the default GST rate and
 * night window). Keys and their validation live in src/settings/.
 */
export const platformSettings = pgTable('platform_settings', {
  key: varchar('key', { length: 100 }).primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
});

// ---------------------------------------------------------------------------
// Quotes (SRS §8 CUS-WEB-005, BKG-002)
// ---------------------------------------------------------------------------

/**
 * A priced trip request. Each option is one vehicle category with the rule
 * that priced it and the fare in paise. A booking is made from a quote that
 * has not expired, so the fare shown is the fare charged.
 */
export const quotes = pgTable(
  'quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
    pickupCityId: uuid('pickup_city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'restrict' }),
    dropCityId: uuid('drop_city_id').references(() => cities.id, {
      onDelete: 'restrict',
    }),
    /** `{ address, latitude, longitude }` as entered. */
    pickup: jsonb('pickup').notNull(),
    drop: jsonb('drop'),
    pickupAt: timestamp('pickup_at', { withTimezone: true }).notNull(),
    returnAt: timestamp('return_at', { withTimezone: true }),
    hours: integer('hours'),
    passengers: integer('passengers').notNull().default(1),
    /** Total km priced (both ways for a round trip). */
    distanceKm: doublePrecision('distance_km').notNull(),
    /** `google` (driving distance) or `estimate` (straight line × road factor). */
    distanceSource: varchar('distance_source', { length: 20 }).notNull(),
    /** `[{ vehicleCategoryId, pricingRuleId, fare }]`, fare amounts in paise. */
    options: jsonb('options').notNull(),
    customerUserId: uuid('customer_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ipAddress: varchar('ip_address', { length: 45 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('quotes_created_at_idx').on(t.createdAt)],
);

export type Quote = typeof quotes.$inferSelect;

// ---------------------------------------------------------------------------
// Bookings (SRS §10, BR-008, BR-018)
// ---------------------------------------------------------------------------

/** SRS §10.1 lifecycle, from the point a customer books (quotes come before). */
export const bookingStatus = pgEnum('booking_status', [
  'pending_approval',
  'pending_payment',
  'payment_confirmed',
  'confirmed',
  'vendor_offered',
  'vendor_accepted',
  'driver_assigned',
  'driver_reached',
  'trip_started',
  'trip_completed',
  'invoice_generated',
  'settled',
  'cancelled',
]);

export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Human-readable and immutable, e.g. `GCX-7KQ4M2` (BKG-001). */
    reference: varchar('reference', { length: 20 }).notNull().unique(),
    customerUserId: uuid('customer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** A quote is booked at most once. */
    quoteId: uuid('quote_id')
      .notNull()
      .unique()
      .references(() => quotes.id, { onDelete: 'restrict' }),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
    vehicleCategoryId: uuid('vehicle_category_id')
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: 'restrict' }),
    pickupCityId: uuid('pickup_city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'restrict' }),
    dropCityId: uuid('drop_city_id').references(() => cities.id, {
      onDelete: 'restrict',
    }),
    /** Route snapshot (BKG-004): address and coordinates as booked. */
    pickup: jsonb('pickup').notNull(),
    drop: jsonb('drop'),
    pickupAt: timestamp('pickup_at', { withTimezone: true }).notNull(),
    returnAt: timestamp('return_at', { withTimezone: true }),
    hours: integer('hours'),
    passengers: integer('passengers').notNull(),
    distanceKm: doublePrecision('distance_km').notNull(),
    passengerName: varchar('passenger_name', { length: 150 }).notNull(),
    passengerMobile: varchar('passenger_mobile', { length: 20 }).notNull(),
    passengerEmail: varchar('passenger_email', { length: 255 }),
    specialNotes: text('special_notes'),
    /**
     * Fare snapshot (BKG-002, PRICE-012, BR-008): the quoted breakdown in paise,
     * the rule that priced it and the vehicle as shown. Never recalculated.
     */
    fareSnapshot: jsonb('fare_snapshot').notNull(),
    totalPaise: integer('total_paise').notNull(),
    status: bookingStatus('status').notNull().default('pending_payment'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    /** Kept from the amount paid when the booking was cancelled (paise). */
    cancellationChargePaise: integer('cancellation_charge_paise'),
    /** The policy that set the charge; no FK so the table can be declared later. */
    cancellationPolicyId: uuid('cancellation_policy_id'),
    /** Client-chosen key: a retried request returns the same booking. */
    /** Billed to a company (SRS §26); null = the customer pays. */
    corporateAccountId: uuid('corporate_account_id').references(
      (): AnyPgColumn => corporateAccounts.id,
      { onDelete: 'restrict' },
    ),
    /** Postpaid: no payment now; billed on the company's statement (CORP-003). */
    postpaid: boolean('postpaid').notNull().default(false),
    /** Department or cost center (CORP-004). */
    costCenter: varchar('cost_center', { length: 100 }),
    /** Who made the booking, when not the traveller (an Operations user). */
    bookedByUserId: uuid('booked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Company approval (CORP-006). */
    approvedByUserId: uuid('approved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    idempotencyKey: varchar('idempotency_key', { length: 100 }),
    ...timestamps,
  },
  (t) => [
    index('bookings_customer_idx').on(t.customerUserId, t.pickupAt),
    index('bookings_status_idx').on(t.status, t.pickupAt),
    index('bookings_pickup_at_idx').on(t.pickupAt),
    uniqueIndex('bookings_customer_idempotency_unique')
      .on(t.customerUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check('bookings_total_non_negative', sql`${t.totalPaise} >= 0`),
  ],
);

export type Booking = typeof bookings.$inferSelect;

/** Every status change, timestamped and attributed (BKG-011). Append-only by convention. */
export const bookingStatusHistory = pgTable(
  'booking_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    /** Null for the first entry (created). */
    fromStatus: bookingStatus('from_status'),
    toStatus: bookingStatus('to_status').notNull(),
    /** Null when the system made the change. */
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** `customer`, `staff`, `vendor`, `driver` or `system`. */
    actorType: varchar('actor_type', { length: 20 }).notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('booking_status_history_booking_idx').on(t.bookingId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Payments (SRS §19; Super Admin UI §16)
// ---------------------------------------------------------------------------

export const paymentStatus = pgEnum('payment_status', [
  'initiated',
  'paid',
  'failed',
  'refunded',
  'partially_refunded',
]);

/** One gateway order per payment attempt for a booking. Amounts in paise. */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    amountPaise: integer('amount_paise').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    status: paymentStatus('status').notNull().default('initiated'),
    gateway: varchar('gateway', { length: 20 }).notNull().default('razorpay'),
    /** `booking`: the fare before the trip; `balance`: extras after it. */
    purpose: varchar('purpose', { length: 20 }).notNull().default('booking'),
    gatewayOrderId: varchar('gateway_order_id', { length: 64 })
      .notNull()
      .unique(),
    gatewayPaymentId: varchar('gateway_payment_id', { length: 64 }).unique(),
    /** upi, card, netbanking, wallet… as reported by the gateway. */
    method: varchar('method', { length: 30 }),
    failureReason: text('failure_reason'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('payments_booking_idx').on(t.bookingId),
    index('payments_status_idx').on(t.status, t.createdAt),
    check('payments_amount_positive', sql`${t.amountPaise} > 0`),
  ],
);

export type Payment = typeof payments.$inferSelect;

/**
 * Gateway webhooks received, keyed by the gateway's event id, so a redelivered
 * event is processed once (BR-010) and every callback is kept for reconciliation.
 */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: varchar('id', { length: 100 }).primaryKey(),
    gateway: varchar('gateway', { length: 20 }).notNull(),
    type: varchar('type', { length: 60 }).notNull(),
    paymentId: uuid('payment_id').references(() => payments.id, {
      onDelete: 'set null',
    }),
    payload: jsonb('payload').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('payment_events_payment_idx').on(t.paymentId)],
);

// ---------------------------------------------------------------------------
// Cancellation policies and refunds (SRS §20, BR-011; Super Admin UI §15, §17)
// ---------------------------------------------------------------------------

/**
 * How much of the fare is kept when a paid booking is cancelled. `windows` is
 * `[{ minHoursBefore, chargePercent, fixedChargePaise }]`: the first window
 * (largest `minHoursBefore` first) that the cancellation falls in applies.
 * The policy in effect at the time of cancellation is used (BR-011).
 */
export const cancellationPolicies = pgTable(
  'cancellation_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 150 }).notNull(),
    /** Null = every service type without a policy of its own. */
    serviceTypeId: uuid('service_type_id').references(() => serviceTypes.id, {
      onDelete: 'restrict',
    }),
    windows: jsonb('windows').notNull(),
    /** Charged when the customer doesn't turn up, or cancels after pickup time. */
    noShowChargePercent: integer('no_show_charge_percent')
      .notNull()
      .default(100),
    effectiveFrom: timestamp('effective_from', { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('cancellation_policies_lookup_idx').on(
      t.serviceTypeId,
      t.effectiveFrom,
    ),
    check(
      'cancellation_policies_no_show_range',
      sql`${t.noShowChargePercent} between 0 and 100`,
    ),
    check(
      'cancellation_policies_effective_order',
      sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`,
    ),
  ],
);

export type CancellationPolicy = typeof cancellationPolicies.$inferSelect;

/**
 * `pending`: created, or sent to the gateway and not yet confirmed
 * (`gateway_refund_id` set once sent); `processed`: the gateway refunded it;
 * `failed`: the gateway refused or could not be reached (Finance can retry).
 */
export const refundStatus = pgEnum('refund_status', [
  'pending',
  'processed',
  'failed',
]);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    amountPaise: integer('amount_paise').notNull(),
    status: refundStatus('status').notNull().default('pending'),
    gatewayRefundId: varchar('gateway_refund_id', { length: 64 }).unique(),
    reason: text('reason').notNull(),
    failureReason: text('failure_reason'),
    attempts: integer('attempts').notNull().default(0),
    requestedBy: uuid('requested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('refunds_payment_idx').on(t.paymentId),
    index('refunds_status_idx').on(t.status, t.createdAt),
    check('refunds_amount_positive', sql`${t.amountPaise} > 0`),
  ],
);

export type Refund = typeof refunds.$inferSelect;

// ---------------------------------------------------------------------------
// Vendors (SRS §12-13; Vendor UI §1-5)
// ---------------------------------------------------------------------------

/**
 * Draft → Submitted → Under review → Approved → Active ⇄ Suspended; any → Deactivated.
 * Rejected goes back to the vendor to fix and resubmit (VEN-ONB-010).
 * Only `active` vendors receive bookings (BR-001, BR-014).
 */
export const vendorStatus = pgEnum('vendor_status', [
  'draft',
  'submitted',
  'under_review',
  'approved',
  'rejected',
  'active',
  'suspended',
  'deactivated',
]);

export const vendors = pgTable(
  'vendors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Human-readable, e.g. `VND-7KQ4M2`. */
    code: varchar('code', { length: 20 }).notNull().unique(),
    displayName: varchar('display_name', { length: 150 }).notNull(),
    legalName: varchar('legal_name', { length: 200 }),
    businessType: varchar('business_type', { length: 40 }),
    contactName: varchar('contact_name', { length: 150 }).notNull(),
    /** E.164. */
    mobile: varchar('mobile', { length: 20 }).notNull(),
    email: varchar('email', { length: 255 }),
    alternateMobile: varchar('alternate_mobile', { length: 20 }),
    website: varchar('website', { length: 255 }),
    yearsInBusiness: integer('years_in_business'),
    /** `{ line1, line2, city, state, country, pincode }`. */
    address: jsonb('address'),
    billingAddress: jsonb('billing_address'),
    pan: varchar('pan', { length: 10 }),
    gstin: varchar('gstin', { length: 15 }),
    registrationNumber: varchar('registration_number', { length: 50 }),
    /** `{ accountHolderName, bankName, accountNumber, ifsc, branch, upiId, settlementPreference }`. */
    bank: jsonb('bank'),
    /** Approximate fleet size (VEN-ONB-004). */
    driverCapacity: integer('driver_capacity'),
    vehicleCapacity: integer('vehicle_capacity'),
    status: vendorStatus('status').notNull().default('draft'),
    /** Last rejection or suspension reason shown to the vendor. */
    statusReason: text('status_reason'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('vendors_status_idx').on(t.status),
    index('vendors_mobile_idx').on(t.mobile),
  ],
);

export type Vendor = typeof vendors.$inferSelect;

/** Cities a vendor serves (VEN-ONB-005). */
export const vendorCities = pgTable(
  'vendor_cities',
  {
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    cityId: uuid('city_id')
      .notNull()
      .references(() => cities.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.vendorId, t.cityId] }),
    index('vendor_cities_city_idx').on(t.cityId),
  ],
);

/** Services a vendor provides (VEN-ONB-005). */
export const vendorServiceTypes = pgTable(
  'vendor_service_types',
  {
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.vendorId, t.serviceTypeId] })],
);

/** Vehicle categories a vendor can supply (VEN-ONB-006). */
export const vendorVehicleCategories = pgTable(
  'vendor_vehicle_categories',
  {
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    vehicleCategoryId: uuid('vehicle_category_id')
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.vendorId, t.vehicleCategoryId] })],
);

/** Every vendor status change, timestamped and attributed (VEN-ONB-012). */
export const vendorStatusHistory = pgTable(
  'vendor_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    fromStatus: vendorStatus('from_status'),
    toStatus: vendorStatus('to_status').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('vendor_status_history_vendor_idx').on(t.vendorId, t.createdAt),
  ],
);

/**
 * Commercial terms (VEN-ONB-007), versioned by effective dates. `commission`:
 * GoCabxi keeps `commission_bp` of the fare; `fixed_payout`: the vendor gets
 * `fixed_payout_paise` per trip. Amounts in paise.
 */
export const vendorCommercialTerms = pgTable(
  'vendor_commercial_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'cascade' }),
    model: varchar('model', { length: 20 }).notNull(),
    commissionBp: integer('commission_bp'),
    fixedPayoutPaise: integer('fixed_payout_paise'),
    minimumPayoutPaise: integer('minimum_payout_paise').notNull().default(0),
    notes: text('notes'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('vendor_commercial_terms_vendor_idx').on(t.vendorId, t.effectiveFrom),
    check(
      'vendor_commercial_terms_model',
      sql`(${t.model} = 'commission' and ${t.commissionBp} between 0 and 10000)
        or (${t.model} = 'fixed_payout' and ${t.fixedPayoutPaise} >= 0)`,
    ),
    check(
      'vendor_commercial_terms_effective_order',
      sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Drivers and vehicles (SRS §14, §16; Vendor UI §9-17)
// ---------------------------------------------------------------------------

/**
 * Verification and account state. `pending` until GoCabxi approves; only
 * `active` drivers and vehicles can be assigned (BR-002, BR-003, BR-015).
 */
export const fleetStatus = pgEnum('fleet_status', [
  'pending',
  'active',
  'rejected',
  'suspended',
  'deactivated',
]);

/** Where a driver is right now (set by the driver app and dispatch later). */
export const driverAvailability = pgEnum('driver_availability', [
  'offline',
  'available',
  'assigned',
  'on_trip',
]);

export const drivers = pgTable(
  'drivers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    /** The driver's sign-in account (OTP on their mobile). One driver record per user. */
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'restrict' }),
    fullName: varchar('full_name', { length: 150 }).notNull(),
    mobile: varchar('mobile', { length: 20 }).notNull(),
    email: varchar('email', { length: 255 }),
    dateOfBirth: date('date_of_birth'),
    gender: varchar('gender', { length: 20 }),
    address: text('address'),
    cityId: uuid('city_id').references(() => cities.id, {
      onDelete: 'restrict',
    }),
    emergencyContactName: varchar('emergency_contact_name', { length: 150 }),
    emergencyContactMobile: varchar('emergency_contact_mobile', { length: 20 }),
    govIdType: varchar('gov_id_type', { length: 30 }),
    govIdNumber: varchar('gov_id_number', { length: 30 }),
    licenseNumber: varchar('license_number', { length: 20 }).notNull(),
    licenseCategory: varchar('license_category', { length: 20 }).notNull(),
    licenseIssueDate: date('license_issue_date'),
    licenseExpiry: date('license_expiry').notNull(),
    status: fleetStatus('status').notNull().default('pending'),
    statusReason: text('status_reason'),
    availability: driverAvailability('availability')
      .notNull()
      .default('offline'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('drivers_vendor_idx').on(t.vendorId, t.status),
    index('drivers_license_expiry_idx').on(t.licenseExpiry),
    uniqueIndex('drivers_license_unique').on(t.licenseNumber),
  ],
);

export type Driver = typeof drivers.$inferSelect;

export const vehicles = pgTable(
  'vehicles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    /** Normalised: capitals, no spaces, e.g. `TN01AB1234`. */
    registrationNumber: varchar('registration_number', { length: 15 })
      .notNull()
      .unique(),
    make: varchar('make', { length: 60 }).notNull(),
    model: varchar('model', { length: 60 }).notNull(),
    vehicleCategoryId: uuid('vehicle_category_id')
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: 'restrict' }),
    fuelType: varchar('fuel_type', { length: 20 }).notNull(),
    seatingCapacity: integer('seating_capacity').notNull(),
    manufacturingYear: integer('manufacturing_year'),
    color: varchar('color', { length: 30 }),
    hasAc: boolean('has_ac').notNull().default(true),
    insuranceExpiry: date('insurance_expiry').notNull(),
    permitExpiry: date('permit_expiry').notNull(),
    fitnessExpiry: date('fitness_expiry').notNull(),
    pucExpiry: date('puc_expiry'),
    status: fleetStatus('status').notNull().default('pending'),
    statusReason: text('status_reason'),
    /** Vehicle photo in file storage. */
    photoKey: varchar('photo_key', { length: 200 }),
    /** Taken off the road temporarily by the vendor (FLT-004). */
    inMaintenance: boolean('in_maintenance').notNull().default(false),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('vehicles_vendor_idx').on(t.vendorId, t.status),
    check('vehicles_seating_positive', sql`${t.seatingCapacity} > 0`),
  ],
);

export type Vehicle = typeof vehicles.$inferSelect;

/** Which drivers may drive which vehicles (DRV-MGT-005, FLT-005); ended, not deleted. */
export const driverVehicles = pgTable(
  'driver_vehicles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    vehicleId: uuid('vehicle_id')
      .notNull()
      .references(() => vehicles.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    uniqueIndex('driver_vehicles_active_unique')
      .on(t.driverId, t.vehicleId)
      .where(sql`${t.endedAt} is null`),
    index('driver_vehicles_vehicle_idx').on(t.vehicleId),
  ],
);

/** Status changes of drivers and vehicles (DRV-MGT-010, FLT-008). */
export const fleetStatusHistory = pgTable(
  'fleet_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entityType: varchar('entity_type', { length: 10 }).notNull(),
    entityId: uuid('entity_id').notNull(),
    fromStatus: fleetStatus('from_status'),
    toStatus: fleetStatus('to_status').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('fleet_status_history_entity_idx').on(
      t.entityType,
      t.entityId,
      t.createdAt,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Dispatch (SRS §17; BKG-005..012; BR-005..007, BR-013)
// ---------------------------------------------------------------------------

/**
 * `offered` waits for the vendor until `respond_by`; `accepted` holds the
 * booking; the others are closed. A booking has at most one open offer.
 */
export const offerStatus = pgEnum('offer_status', [
  'offered',
  'accepted',
  'rejected',
  'expired',
  'withdrawn',
]);

export const bookingOffers = pgTable(
  'booking_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    status: offerStatus('status').notNull().default('offered'),
    offeredAt: timestamp('offered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    respondBy: timestamp('respond_by', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    /** Null when the system offered it. */
    offeredBy: uuid('offered_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    respondedBy: uuid('responded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
  },
  (t) => [
    uniqueIndex('booking_offers_one_open')
      .on(t.bookingId)
      .where(sql`${t.status} in ('offered', 'accepted')`),
    index('booking_offers_vendor_idx').on(t.vendorId, t.status),
    index('booking_offers_due_idx')
      .on(t.respondBy)
      .where(sql`${t.status} = 'offered'`),
  ],
);

export type BookingOffer = typeof bookingOffers.$inferSelect;

export const driverAssignments = pgTable(
  'driver_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'restrict' }),
    vehicleId: uuid('vehicle_id')
      .notNull()
      .references(() => vehicles.id, { onDelete: 'restrict' }),
    /** `active` until replaced, released or the booking is cancelled. */
    isActive: boolean('is_active').notNull().default(true),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    assignedBy: uuid('assigned_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason'),
  },
  (t) => [
    uniqueIndex('driver_assignments_one_active')
      .on(t.bookingId)
      .where(sql`${t.isActive}`),
    index('driver_assignments_driver_idx').on(t.driverId, t.isActive),
    index('driver_assignments_vehicle_idx').on(t.vehicleId, t.isActive),
  ],
);

// ---------------------------------------------------------------------------
// Trips (SRS §18; DRV-APP-003..011): operational state, linked to the booking
// ---------------------------------------------------------------------------

export const tripStatus = pgEnum('trip_status', [
  'assigned',
  'confirmed',
  'en_route',
  'arrived',
  'started',
  'completed',
  'cancelled',
]);

export const trips = pgTable(
  'trips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'restrict' }),
    vehicleId: uuid('vehicle_id')
      .notNull()
      .references(() => vehicles.id, { onDelete: 'restrict' }),
    status: tripStatus('status').notNull().default('assigned'),
    /** 4 digits the customer gives the driver to start (DRV-APP-007). Shown only to the customer. */
    startOtp: varchar('start_otp', { length: 4 }).notNull(),
    startOtpAttempts: integer('start_otp_attempts').notNull().default(0),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    enRouteAt: timestamp('en_route_at', { withTimezone: true }),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    startOdometerKm: integer('start_odometer_km'),
    endOdometerKm: integer('end_odometer_km'),
    /** Distance actually driven (odometer difference, or as reported). */
    actualKm: doublePrecision('actual_km'),
    waitingMinutes: integer('waiting_minutes'),
    /** Expenses paid during the trip (DRV-APP-011), in paise. */
    tollPaise: integer('toll_paise'),
    parkingPaise: integer('parking_paise'),
    otherExpensesPaise: integer('other_expenses_paise'),
    completionNotes: text('completion_notes'),
    /** An open exception (breakdown, delay…) waiting for Operations. */
    hasOpenException: boolean('has_open_exception').notNull().default(false),
    /** The driver's latest GPS fix (live tracking). */
    lastLatitude: doublePrecision('last_latitude'),
    lastLongitude: doublePrecision('last_longitude'),
    lastHeading: doublePrecision('last_heading'),
    lastSpeedKmh: doublePrecision('last_speed_kmh'),
    lastLocationAt: timestamp('last_location_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('trips_driver_idx').on(t.driverId, t.status),
    index('trips_exception_idx')
      .on(t.hasOpenException)
      .where(sql`${t.hasOpenException}`),
  ],
);

export type Trip = typeof trips.$inferSelect;

/** Everything that happened on a trip, with where and who (SRS §18, OPS-002). */
export const tripEvents = pgTable(
  'trip_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 40 }).notNull(),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    note: text('note'),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorType: varchar('actor_type', { length: 20 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('trip_events_trip_idx').on(t.tripId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Final fare and invoices (SRS §19, PRICE-007..009, BR-008, BR-019)
// ---------------------------------------------------------------------------

/**
 * The fare after the trip: the locked booking fare plus extras from the trip
 * (extra km, waiting, toll/parking at actual) and any Operations adjustment.
 * Amounts in paise.
 */
export const finalFares = pgTable('final_fares', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookingId: uuid('booking_id')
    .notNull()
    .unique()
    .references(() => bookings.id, { onDelete: 'restrict' }),
  /** The booked total, from the fare snapshot. */
  bookedTotalPaise: integer('booked_total_paise').notNull(),
  /** `[{ code, label, amountPaise, taxable }]` added after the trip. */
  extras: jsonb('extras').notNull(),
  extrasTaxPaise: integer('extras_tax_paise').notNull(),
  totalPaise: integer('total_paise').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  /** Trip facts used: actual km, billable km, tolerance, waiting minutes… */
  basis: jsonb('basis').notNull(),
  waived: text('waived')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  adjustmentPaise: integer('adjustment_paise').notNull().default(0),
  adjustmentReason: text('adjustment_reason'),
  adjustedBy: uuid('adjusted_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  ...timestamps,
});

export type FinalFare = typeof finalFares.$inferSelect;

/** Last invoice number used per financial year (gap-free sequence). */
export const invoiceCounters = pgTable('invoice_counters', {
  financialYear: varchar('financial_year', { length: 7 }).primaryKey(),
  lastNumber: integer('last_number').notNull(),
});

/**
 * GST tax invoice to the customer (CUS-APP-008). Immutable once issued
 * (BR-019): corrections will be credit notes, not edits.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. `GCX/2026-27/000001`: at most 16 characters, unique per financial year. */
    number: varchar('number', { length: 16 }).notNull().unique(),
    financialYear: varchar('financial_year', { length: 7 }).notNull(),
    bookingId: uuid('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    supplier: jsonb('supplier').notNull(),
    customer: jsonb('customer').notNull(),
    /** State where the passenger embarks (IGST Act s.12(9)). */
    placeOfSupply: varchar('place_of_supply', { length: 100 }).notNull(),
    interState: boolean('inter_state').notNull(),
    sac: varchar('sac', { length: 10 }).notNull(),
    /** `[{ description, amountPaise, taxable }]`. */
    lines: jsonb('lines').notNull(),
    taxablePaise: integer('taxable_paise').notNull(),
    nonTaxablePaise: integer('non_taxable_paise').notNull(),
    gstRateBp: integer('gst_rate_bp').notNull(),
    cgstPaise: integer('cgst_paise').notNull(),
    sgstPaise: integer('sgst_paise').notNull(),
    igstPaise: integer('igst_paise').notNull(),
    totalPaise: integer('total_paise').notNull(),
    paidPaise: integer('paid_paise').notNull(),
  },
  (t) => [index('invoices_issued_idx').on(t.issuedAt)],
);

export type Invoice = typeof invoices.$inferSelect;

// ---------------------------------------------------------------------------
// Vendor earnings and settlements (SRS §19 vendor_settlements, VEN-010)
// ---------------------------------------------------------------------------

/** `pending` → in a settlement batch → `settled` when the batch is paid; `on_hold` without terms. */
export const earningStatus = pgEnum('earning_status', [
  'pending',
  'on_hold',
  'in_settlement',
  'settled',
]);

/** What the vendor earns from one invoiced booking. Amounts in paise. */
export const vendorEarnings = pgTable(
  'vendor_earnings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    /** Fare excluding GST (the invoice's taxable value). */
    farePaise: integer('fare_paise').notNull(),
    /** Tolls/parking the driver paid, reimbursed in full. */
    reimbursementsPaise: integer('reimbursements_paise').notNull(),
    commissionPaise: integer('commission_paise').notNull(),
    payoutPaise: integer('payout_paise').notNull(),
    /** The commercial terms used, as they were (model, rates). */
    terms: jsonb('terms'),
    status: earningStatus('status').notNull().default('pending'),
    settlementId: uuid('settlement_id'),
    ...timestamps,
  },
  (t) => [
    index('vendor_earnings_vendor_idx').on(t.vendorId, t.status),
    index('vendor_earnings_settlement_idx').on(t.settlementId),
  ],
);

export type VendorEarning = typeof vendorEarnings.$inferSelect;

export const settlementStatus = pgEnum('settlement_status', [
  'draft',
  'approved',
  'paid',
  'cancelled',
]);

/** A payout batch to one vendor (draft → approved → paid). */
export const vendorSettlements = pgTable(
  'vendor_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. `STL-7KQ4M2`. */
    reference: varchar('reference', { length: 20 }).notNull().unique(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    /** Earnings from invoices issued before this instant. */
    upTo: timestamp('up_to', { withTimezone: true }).notNull(),
    earningsCount: integer('earnings_count').notNull(),
    payoutPaise: integer('payout_paise').notNull(),
    /** The vendor's bank details when created. */
    bank: jsonb('bank'),
    status: settlementStatus('status').notNull().default('draft'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvedBy: uuid('approved_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    paidBy: uuid('paid_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** Bank transfer reference (UTR). */
    paymentReference: varchar('payment_reference', { length: 64 }),
    notes: text('notes'),
    ...timestamps,
  },
  (t) => [index('vendor_settlements_vendor_idx').on(t.vendorId, t.status)],
);

export type VendorSettlement = typeof vendorSettlements.$inferSelect;

// ---------------------------------------------------------------------------
// Customer support (SRS §22 SUP-001..009)
// ---------------------------------------------------------------------------

/** Configurable ticket categories (SUP-003); seeded with the SRS list. */
export const supportCategories = pgTable('support_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: varchar('key', { length: 40 }).notNull().unique(),
  name: varchar('name', { length: 100 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
});

export type SupportCategory = typeof supportCategories.$inferSelect;

export const ticketPriority = pgEnum('ticket_priority', [
  'low',
  'medium',
  'high',
  'critical',
]);

/** Response and resolution targets per priority (SUP-006). */
export const supportSlaPolicies = pgTable('support_sla_policies', {
  priority: ticketPriority('priority').primaryKey(),
  responseMinutes: integer('response_minutes').notNull(),
  resolutionMinutes: integer('resolution_minutes').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const ticketStatus = pgEnum('ticket_status', [
  'open',
  'in_progress',
  'waiting_on_customer',
  'resolved',
  'closed',
]);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. `TKT-7KQ4M2`. */
    number: varchar('number', { length: 20 }).notNull().unique(),
    /** Who the ticket is for: the person who raised it, or the customer staff raised it for. */
    raisedByUserId: uuid('raised_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** `customer` | `vendor` | `driver` | `staff` (created by staff on someone's behalf). */
    raisedVia: varchar('raised_via', { length: 20 }).notNull(),
    bookingId: uuid('booking_id').references(() => bookings.id, {
      onDelete: 'restrict',
    }),
    vendorId: uuid('vendor_id').references(() => vendors.id, {
      onDelete: 'restrict',
    }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => supportCategories.id, { onDelete: 'restrict' }),
    priority: ticketPriority('priority').notNull().default('medium'),
    subject: varchar('subject', { length: 200 }).notNull(),
    status: ticketStatus('status').notNull().default('open'),
    /** Team the ticket sits with (SUP-005): support, operations, finance. */
    team: varchar('team', { length: 20 }).notNull().default('support'),
    assignedToUserId: uuid('assigned_to_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    firstResponseDueAt: timestamp('first_response_due_at', {
      withTimezone: true,
    }).notNull(),
    resolutionDueAt: timestamp('resolution_due_at', {
      withTimezone: true,
    }).notNull(),
    firstRespondedAt: timestamp('first_responded_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closureReason: varchar('closure_reason', { length: 40 }),
    /** 0 = not escalated (SUP-009). */
    escalationLevel: integer('escalation_level').notNull().default(0),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('support_tickets_raised_by_idx').on(t.raisedByUserId, t.createdAt),
    index('support_tickets_status_idx').on(t.status, t.priority),
    index('support_tickets_assignee_idx').on(t.assignedToUserId, t.status),
    index('support_tickets_booking_idx').on(t.bookingId),
    index('support_tickets_vendor_idx').on(t.vendorId),
  ],
);

export type SupportTicket = typeof supportTickets.$inferSelect;

/** Replies, internal notes (SUP-007) and system entries (status, assignment). */
export const supportTicketMessages = pgTable(
  'support_ticket_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => supportTickets.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** `customer` | `vendor` | `driver` | `staff` | `system`. */
    authorType: varchar('author_type', { length: 20 }).notNull(),
    body: text('body').notNull(),
    /** Staff-only; never shown to the person who raised the ticket. */
    internal: boolean('internal').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('support_ticket_messages_ticket_idx').on(t.ticketId, t.createdAt),
  ],
);

export type SupportTicketMessage = typeof supportTicketMessages.$inferSelect;

// ---------------------------------------------------------------------------
// Booking changes (SRS CAN-005, CAN-006, ADM-004)
// ---------------------------------------------------------------------------

/**
 * Each reschedule or edit of a booking after it was made: what changed, the
 * fare before and after, any refund it caused, who did it and why.
 */
export const bookingChanges = pgTable(
  'booking_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    /** reschedule | details */
    kind: varchar('kind', { length: 20 }).notNull(),
    previousValue: jsonb('previous_value').notNull(),
    newValue: jsonb('new_value').notNull(),
    fareBeforePaise: integer('fare_before_paise'),
    fareAfterPaise: integer('fare_after_paise'),
    refundId: uuid('refund_id').references(() => refunds.id, {
      onDelete: 'set null',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorType: varchar('actor_type', { length: 20 }).notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('booking_changes_booking_idx').on(t.bookingId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Trip ratings (SRS CUS-APP-009, DRV-MGT-009)
// ---------------------------------------------------------------------------

/**
 * The customer's rating of a completed trip: overall stars, optional scores
 * per aspect, tags and a comment. Tied to the driver, vehicle and vendor who
 * did the trip. Support can hide one (abusive or unfair); hidden ratings
 * don't count in averages.
 */
export const tripRatings = pgTable(
  'trip_ratings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    customerUserId: uuid('customer_user_id')
      .notNull()
      .references(() => users.id),
    driverId: uuid('driver_id').references(() => drivers.id, {
      onDelete: 'set null',
    }),
    vehicleId: uuid('vehicle_id').references(() => vehicles.id, {
      onDelete: 'set null',
    }),
    vendorId: uuid('vendor_id').references(() => vendors.id, {
      onDelete: 'set null',
    }),
    stars: integer('stars').notNull(),
    /** e.g. { punctuality: 4, cleanliness: 5 } */
    aspects: jsonb('aspects').notNull().default({}),
    tags: jsonb('tags').notNull().default([]),
    comment: text('comment'),
    /** Opened automatically for a low rating. */
    supportTicketId: uuid('support_ticket_id').references(
      () => supportTickets.id,
      { onDelete: 'set null' },
    ),
    hiddenAt: timestamp('hidden_at', { withTimezone: true }),
    hiddenBy: uuid('hidden_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    hiddenReason: text('hidden_reason'),
    ...timestamps,
  },
  (t) => [
    check('trip_ratings_stars_check', sql`${t.stars} between 1 and 5`),
    index('trip_ratings_driver_idx').on(t.driverId, t.createdAt),
    index('trip_ratings_vendor_idx').on(t.vendorId, t.createdAt),
  ],
);

export type TripRating = typeof tripRatings.$inferSelect;

// ---------------------------------------------------------------------------
// Coupons and promotions (SRS §25, MKT-001 to MKT-007)
// ---------------------------------------------------------------------------

/**
 * A discount code. Empty eligibility lists mean "any". Discounts are funded
 * by GoCabxi: the vendor is paid on the fare before the discount.
 */
export const coupons = pgTable(
  'coupons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: varchar('code', { length: 30 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    /** percent | fixed */
    discountType: varchar('discount_type', { length: 10 }).notNull(),
    percentBp: integer('percent_bp'),
    amountPaise: integer('amount_paise'),
    /** Cap on a percentage discount. */
    maxDiscountPaise: integer('max_discount_paise'),
    /** Minimum fare before discount and GST. */
    minFarePaise: integer('min_fare_paise').notNull().default(0),
    serviceTypeIds: jsonb('service_type_ids').notNull().default([]),
    vehicleCategoryIds: jsonb('vehicle_category_ids').notNull().default([]),
    /** Pickup cities. */
    cityIds: jsonb('city_ids').notNull().default([]),
    /** [{ pickupCityId, dropCityId }] */
    routes: jsonb('routes').notNull().default([]),
    /** all | new | existing */
    customerEligibility: varchar('customer_eligibility', { length: 10 })
      .notNull()
      .default('all'),
    /** Total uses across all customers; null = no limit. */
    usageLimit: integer('usage_limit'),
    /** Uses per customer; null = no limit. */
    perCustomerLimit: integer('per_customer_limit').default(1),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** May be combined with other stackable coupons (MKT-006). */
    stackable: boolean('stackable').notNull().default(false),
    /** Listed under Offers in the apps. */
    visible: boolean('visible').notNull().default(false),
    /** active | paused | archived */
    status: varchar('status', { length: 10 }).notNull().default('active'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    check(
      'coupons_value_check',
      sql`(${t.discountType} = 'percent' and ${t.percentBp} between 1 and 10000) or (${t.discountType} = 'fixed' and ${t.amountPaise} > 0)`,
    ),
  ],
);

/** Each use of a coupon on a booking, with the discount given (MKT-007). */
export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    couponId: uuid('coupon_id')
      .notNull()
      .references(() => coupons.id),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    customerUserId: uuid('customer_user_id')
      .notNull()
      .references(() => users.id),
    discountPaise: integer('discount_paise').notNull(),
    /** applied | released (the booking was cancelled) */
    status: varchar('status', { length: 10 }).notNull().default('applied'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('coupon_redemptions_coupon_booking_key').on(
      t.couponId,
      t.bookingId,
    ),
    index('coupon_redemptions_customer_idx').on(t.customerUserId, t.couponId),
  ],
);

export type Coupon = typeof coupons.$inferSelect;

// ---------------------------------------------------------------------------
// Live tracking (SRS OBJ-006, CUS-APP-005, VEN-009)
// ---------------------------------------------------------------------------

/**
 * GPS points the driver app sends from setting off until the trip ends.
 * Kept for a limited time (privacy), then deleted.
 */
export const tripLocations = pgTable(
  'trip_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    /** en_route | arrived | started: the trip stage when recorded. */
    stage: varchar('stage', { length: 20 }).notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    accuracyM: doublePrecision('accuracy_m'),
    speedKmh: doublePrecision('speed_kmh'),
    heading: doublePrecision('heading'),
    /** When the phone took the fix (it may send late, in a batch). */
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('trip_locations_trip_idx').on(t.tripId, t.recordedAt),
    index('trip_locations_received_idx').on(t.receivedAt),
  ],
);

// ---------------------------------------------------------------------------
// Corporate accounts (SRS §26, CORP-001 to CORP-006)
// ---------------------------------------------------------------------------

export const corporateAccounts = pgTable(
  'corporate_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Human-readable, e.g. `CRP-7KQ4M2`. */
    code: varchar('code', { length: 20 }).notNull().unique(),
    name: varchar('name', { length: 150 }).notNull(),
    legalName: varchar('legal_name', { length: 200 }).notNull(),
    gstin: varchar('gstin', { length: 15 }),
    billingAddress: text('billing_address').notNull(),
    /** For GST place of supply. */
    billingState: varchar('billing_state', { length: 100 }).notNull(),
    billingEmail: varchar('billing_email', { length: 255 }).notNull(),
    contactName: varchar('contact_name', { length: 150 }).notNull(),
    contactMobile: varchar('contact_mobile', { length: 20 }).notNull(),
    /** `postpaid`: billed monthly on credit; `prepaid`: each booking is paid. */
    paymentTerms: varchar('payment_terms', { length: 10 })
      .notNull()
      .default('prepaid'),
    /** Most the company may owe at once (postpaid). */
    creditLimitPaise: integer('credit_limit_paise').notNull().default(0),
    /** Days to pay a statement. */
    creditDays: integer('credit_days').notNull().default(30),
    /** Contract discount off the fare before GST, in basis points (CORP-002). */
    discountBp: integer('discount_bp').notNull().default(0),
    /** Employees' bookings wait for a company approver (CORP-006). */
    approvalRequired: boolean('approval_required').notNull().default(false),
    /** The cost centers employees choose from; empty = free text. */
    costCenters: jsonb('cost_centers').notNull().default([]),
    costCenterRequired: boolean('cost_center_required')
      .notNull()
      .default(false),
    /** active | suspended (no new bookings). */
    status: varchar('status', { length: 10 }).notNull().default('active'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    check(
      'corporate_accounts_values',
      sql`${t.creditLimitPaise} >= 0 and ${t.creditDays} between 0 and 180
        and ${t.discountBp} between 0 and 10000
        and ${t.paymentTerms} in ('prepaid', 'postpaid')
        and ${t.status} in ('active', 'suspended')`,
    ),
  ],
);

/** The people who may book on a company account (CORP-001). */
export const corporateMembers = pgTable(
  'corporate_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** employee (books) | approver (also approves) | admin (also sees all bookings and statements). */
    role: varchar('role', { length: 10 }).notNull().default('employee'),
    employeeCode: varchar('employee_code', { length: 50 }),
    defaultCostCenter: varchar('default_cost_center', { length: 100 }),
    /** active | removed */
    status: varchar('status', { length: 10 }).notNull().default('active'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('corporate_members_unique').on(t.accountId, t.userId),
    index('corporate_members_user_idx').on(t.userId, t.status),
  ],
);

/** The monthly bill for a postpaid company (CORP-005). */
export const corporateStatements = pgTable(
  'corporate_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `CST/2627/0001`. */
    number: varchar('number', { length: 20 }).notNull().unique(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'restrict' }),
    /** IST dates, inclusive. */
    periodFrom: varchar('period_from', { length: 10 }).notNull(),
    periodTo: varchar('period_to', { length: 10 }).notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    totalPaise: integer('total_paise').notNull(),
    paidPaise: integer('paid_paise').notNull().default(0),
    /** issued | paid */
    status: varchar('status', { length: 10 }).notNull().default('issued'),
    /** `[{ paidOn, amountPaise, method, reference, recordedBy, recordedAt }]`. */
    payments: jsonb('payments').notNull().default([]),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [index('corporate_statements_account_idx').on(t.accountId, t.issuedAt)],
);

/** What a statement bills: trip invoices and cancellation charges. */
export const corporateStatementItems = pgTable(
  'corporate_statement_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    statementId: uuid('statement_id')
      .notNull()
      .references(() => corporateStatements.id, { onDelete: 'cascade' }),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    /** trip | cancellation | credit_note (a negative amount) */
    kind: varchar('kind', { length: 15 }).notNull(),
    invoiceId: uuid('invoice_id').references(() => invoices.id, {
      onDelete: 'restrict',
    }),
    creditNoteId: uuid('credit_note_id').references(
      (): AnyPgColumn => creditNotes.id,
      { onDelete: 'restrict' },
    ),
    amountPaise: integer('amount_paise').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // A booking is billed once; a credit note is credited once.
    uniqueIndex('corporate_statement_items_booking_unique')
      .on(t.bookingId)
      .where(sql`${t.kind} in ('trip', 'cancellation')`),
    uniqueIndex('corporate_statement_items_credit_note_unique')
      .on(t.creditNoteId)
      .where(sql`${t.creditNoteId} is not null`),
  ],
);

export const statementCounters = pgTable('statement_counters', {
  financialYear: varchar('financial_year', { length: 7 }).primaryKey(),
  lastNumber: integer('last_number').notNull(),
});

export type CorporateAccount = typeof corporateAccounts.$inferSelect;
export type CorporateMember = typeof corporateMembers.$inferSelect;

// ---------------------------------------------------------------------------
// Credit notes (GST: reducing an invoice after it is issued)
// ---------------------------------------------------------------------------

/**
 * Lowers an issued invoice: a fare correction or a goodwill refund. Its own
 * number series; GST is reversed at the invoice's rate and split. The money
 * goes back to the customer's payment, or off a postpaid company's next
 * statement.
 */
export const creditNotes = pgTable(
  'credit_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `GCN/2627/000001`: within GST's 16 characters. */
    number: varchar('number', { length: 16 }).notNull().unique(),
    financialYear: varchar('financial_year', { length: 7 }).notNull(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'restrict' }),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    reason: text('reason').notNull(),
    /** Fare credited, before GST. */
    taxablePaise: integer('taxable_paise').notNull(),
    /** Tolls/parking credited (no GST). */
    nonTaxablePaise: integer('non_taxable_paise').notNull(),
    cgstPaise: integer('cgst_paise').notNull(),
    sgstPaise: integer('sgst_paise').notNull(),
    igstPaise: integer('igst_paise').notNull(),
    totalPaise: integer('total_paise').notNull(),
    /** refund (to the payment) | statement (postpaid) | none (settled another way). */
    settlement: varchar('settlement', { length: 10 }).notNull(),
    /** Taken off the vendor's payout for this trip. */
    vendorRecoveryPaise: integer('vendor_recovery_paise').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('credit_notes_invoice_idx').on(t.invoiceId),
    index('credit_notes_issued_idx').on(t.issuedAt),
    check(
      'credit_notes_amounts',
      sql`${t.taxablePaise} >= 0 and ${t.nonTaxablePaise} >= 0 and ${t.totalPaise} > 0
        and ${t.vendorRecoveryPaise} >= 0`,
    ),
  ],
);

export const creditNoteCounters = pgTable('credit_note_counters', {
  financialYear: varchar('financial_year', { length: 7 }).primaryKey(),
  lastNumber: integer('last_number').notNull(),
});

export type CreditNote = typeof creditNotes.$inferSelect;

// ---------------------------------------------------------------------------
// Documents (VEN-ONB-003, DRV-MGT-004, FLT-002)
// ---------------------------------------------------------------------------

/**
 * A verification document of a vendor, driver or vehicle: its details, one or
 * two files (front and back) in private storage, and GoCabxi's verification.
 * A newly verified document replaces the earlier verified one of its type.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** vendor | driver | vehicle */
    ownerType: varchar('owner_type', { length: 10 }).notNull(),
    /** Always set: whose documents these are, for the vendor's own view. */
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    driverId: uuid('driver_id').references(() => drivers.id, {
      onDelete: 'restrict',
    }),
    vehicleId: uuid('vehicle_id').references(() => vehicles.id, {
      onDelete: 'restrict',
    }),
    /** e.g. `driving_licence`, `rc`, `gst_certificate` (see document-types.ts). */
    type: varchar('type', { length: 40 }).notNull(),
    documentNumber: varchar('document_number', { length: 60 }),
    issueDate: date('issue_date'),
    expiryDate: date('expiry_date'),
    /** `[{ side: front|back, key, contentType, sizeBytes }]` */
    files: jsonb('files').notNull(),
    /** pending | verified | rejected | replaced */
    status: varchar('status', { length: 10 }).notNull().default('pending'),
    rejectionReason: text('rejection_reason'),
    verifiedBy: uuid('verified_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    uploadedBy: uuid('uploaded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('documents_vendor_idx').on(t.vendorId, t.ownerType),
    index('documents_driver_idx').on(t.driverId),
    index('documents_vehicle_idx').on(t.vehicleId),
    index('documents_status_idx').on(t.status, t.createdAt),
    index('documents_expiry_idx').on(t.expiryDate),
    check(
      'documents_owner',
      sql`(${t.ownerType} = 'vendor' and ${t.driverId} is null and ${t.vehicleId} is null)
        or (${t.ownerType} = 'driver' and ${t.driverId} is not null and ${t.vehicleId} is null)
        or (${t.ownerType} = 'vehicle' and ${t.vehicleId} is not null and ${t.driverId} is null)`,
    ),
  ],
);

export type DocumentRow = typeof documents.$inferSelect;

// ---------------------------------------------------------------------------
// CMS: website content (Super Admin UI §26, Customer UI static pages and blog)
// ---------------------------------------------------------------------------

/** Images for website content. Public: served by the API with long caching. */
export const cmsImages = pgTable('cms_images', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: varchar('key', { length: 200 }).notNull().unique(),
  contentType: varchar('content_type', { length: 50 }).notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  alt: varchar('alt', { length: 200 }),
  uploadedBy: uuid('uploaded_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A content page (about-us, terms-and-conditions, ...). Edits go to `draft`;
 * publishing copies it to `live`, which is all the website sees.
 */
export const cmsPages = pgTable('cms_pages', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: varchar('slug', { length: 80 }).notNull().unique(),
  /** `{ title, effectiveDate, sections: [{ key, title, html }], data, seo }` */
  draft: jsonb('draft').notNull(),
  live: jsonb('live'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  ...timestamps,
});

export const cmsCategories = pgTable(
  'cms_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** blog | media */
    kind: varchar('kind', { length: 10 }).notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    slug: varchar('slug', { length: 80 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex('cms_categories_slug_unique').on(t.kind, t.slug)],
);

export const cmsAuthors = pgTable('cms_authors', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 120 }).notNull(),
  slug: varchar('slug', { length: 80 }).notNull().unique(),
  bio: text('bio'),
  photoId: uuid('photo_id').references(() => cmsImages.id, {
    onDelete: 'restrict',
  }),
  ...timestamps,
});

/**
 * Blog articles and media items (press, news, events). `published` with a
 * future `publishAt` is scheduled.
 */
export const cmsPosts = pgTable(
  'cms_posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** blog | media */
    kind: varchar('kind', { length: 10 }).notNull(),
    slug: varchar('slug', { length: 120 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    excerpt: text('excerpt'),
    /** Sanitised HTML from the editor. */
    html: text('html').notNull().default(''),
    featuredImageId: uuid('featured_image_id').references(() => cmsImages.id, {
      onDelete: 'restrict',
    }),
    categoryId: uuid('category_id').references(() => cmsCategories.id, {
      onDelete: 'restrict',
    }),
    authorId: uuid('author_id').references(() => cmsAuthors.id, {
      onDelete: 'restrict',
    }),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    featured: boolean('featured').notNull().default(false),
    /** draft | review | published | archived */
    status: varchar('status', { length: 10 }).notNull().default('draft'),
    publishAt: timestamp('publish_at', { withTimezone: true }),
    readingMinutes: integer('reading_minutes').notNull().default(1),
    /** Media items: press_release | news | event | announcement | other. */
    mediaType: varchar('media_type', { length: 20 }),
    source: varchar('source', { length: 120 }),
    externalUrl: varchar('external_url', { length: 500 }),
    relatedPostIds: jsonb('related_post_ids').notNull().default([]),
    seo: jsonb('seo').notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('cms_posts_slug_unique').on(t.kind, t.slug),
    index('cms_posts_listing_idx').on(t.kind, t.status, t.publishAt),
  ],
);

export const cmsBanners = pgTable(
  'cms_banners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Where it shows, e.g. `home_hero`, `offers`. */
    placement: varchar('placement', { length: 40 }).notNull(),
    title: varchar('title', { length: 150 }).notNull(),
    subtitle: varchar('subtitle', { length: 300 }),
    imageId: uuid('image_id')
      .notNull()
      .references(() => cmsImages.id, { onDelete: 'restrict' }),
    mobileImageId: uuid('mobile_image_id').references(() => cmsImages.id, {
      onDelete: 'restrict',
    }),
    linkUrl: varchar('link_url', { length: 500 }),
    ctaLabel: varchar('cta_label', { length: 40 }),
    sortOrder: integer('sort_order').notNull().default(0),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [index('cms_banners_placement_idx').on(t.placement, t.sortOrder)],
);

export const cmsTestimonials = pgTable('cms_testimonials', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 120 }).notNull(),
  location: varchar('location', { length: 120 }),
  rating: integer('rating').notNull(),
  quote: text('quote').notNull(),
  photoId: uuid('photo_id').references(() => cmsImages.id, {
    onDelete: 'restrict',
  }),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

/** Popular routes (`chennai-to-bangalore`) and destinations: SEO landing pages. */
export const cmsPlaces = pgTable(
  'cms_places',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** route | destination */
    kind: varchar('kind', { length: 12 }).notNull(),
    slug: varchar('slug', { length: 120 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    /** Routes: from and to. */
    fromName: varchar('from_name', { length: 100 }),
    toName: varchar('to_name', { length: 100 }),
    summary: text('summary'),
    html: text('html').notNull().default(''),
    imageId: uuid('image_id').references(() => cmsImages.id, {
      onDelete: 'restrict',
    }),
    seo: jsonb('seo').notNull().default({}),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex('cms_places_slug_unique').on(t.kind, t.slug)],
);

/** SEO for any website path (home, listing pages) not covered above. */
export const cmsSeo = pgTable('cms_seo', {
  id: uuid('id').primaryKey().defaultRandom(),
  path: varchar('path', { length: 200 }).notNull().unique(),
  seo: jsonb('seo').notNull(),
  ...timestamps,
});

// ---------------------------------------------------------------------------
// Website forms: careers, contact enquiries, vendor applications
// ---------------------------------------------------------------------------

/** Job openings on the Careers page. */
export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: varchar('slug', { length: 120 }).notNull().unique(),
  title: varchar('title', { length: 150 }).notNull(),
  department: varchar('department', { length: 80 }).notNull(),
  location: varchar('location', { length: 120 }).notNull(),
  /** full_time | part_time | contract | internship */
  employmentType: varchar('employment_type', { length: 20 }).notNull(),
  experience: varchar('experience', { length: 80 }),
  /** Sanitised HTML. */
  description: text('description').notNull().default(''),
  responsibilities: text('responsibilities').notNull().default(''),
  requirements: text('requirements').notNull().default(''),
  qualifications: text('qualifications').notNull().default(''),
  skills: text('skills')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  salaryRange: varchar('salary_range', { length: 80 }),
  /** Last day to apply (IST). */
  deadline: date('deadline'),
  /** draft | open | closed */
  status: varchar('status', { length: 10 }).notNull().default('draft'),
  /** An outside application page instead of the form. */
  applyUrl: varchar('apply_url', { length: 500 }),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  ...timestamps,
});

/** A file sent with a form, in private storage. */
export interface FormFile {
  /** e.g. resume, attachment, gst_certificate */
  field: string;
  key: string;
  contentType: string;
  sizeBytes: number;
}

export const jobApplications = pgTable(
  'job_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: varchar('reference', { length: 20 }).notNull().unique(),
    /** Null: a general application. */
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'restrict' }),
    fullName: varchar('full_name', { length: 150 }).notNull(),
    email: varchar('email', { length: 255 }).notNull(),
    mobile: varchar('mobile', { length: 20 }).notNull(),
    experience: varchar('experience', { length: 80 }).notNull(),
    currentLocation: varchar('current_location', { length: 120 }).notNull(),
    coverLetter: text('cover_letter'),
    linkedinUrl: varchar('linkedin_url', { length: 300 }),
    portfolioUrl: varchar('portfolio_url', { length: 300 }),
    resume: jsonb('resume').notNull(),
    /** new | reviewing | shortlisted | rejected | hired */
    status: varchar('status', { length: 12 }).notNull().default('new'),
    notes: text('notes'),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    ipAddress: varchar('ip_address', { length: 64 }),
    ...timestamps,
  },
  (t) => [
    index('job_applications_job_idx').on(t.jobId, t.createdAt),
    index('job_applications_status_idx').on(t.status, t.createdAt),
  ],
);

/** Contact Us form submissions. */
export const enquiries = pgTable(
  'enquiries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: varchar('reference', { length: 20 }).notNull().unique(),
    /** booking_support | cancellation | refund | payment | feedback | corporate | vendor | careers | general | other */
    type: varchar('type', { length: 20 }).notNull(),
    fullName: varchar('full_name', { length: 150 }).notNull(),
    mobile: varchar('mobile', { length: 20 }).notNull(),
    email: varchar('email', { length: 255 }).notNull(),
    bookingReference: varchar('booking_reference', { length: 20 }),
    subject: varchar('subject', { length: 200 }).notNull(),
    message: text('message').notNull(),
    attachment: jsonb('attachment'),
    /** new | in_progress | resolved | spam */
    status: varchar('status', { length: 12 }).notNull().default('new'),
    notes: text('notes'),
    handledBy: uuid('handled_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    ipAddress: varchar('ip_address', { length: 64 }),
    ...timestamps,
  },
  (t) => [index('enquiries_status_idx').on(t.status, t.createdAt)],
);

/** "Apply as a vendor" submissions: reviewed by staff, not a vendor account yet. */
export const vendorApplications = pgTable(
  'vendor_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: varchar('reference', { length: 20 }).notNull().unique(),
    companyName: varchar('company_name', { length: 200 }).notNull(),
    contactPerson: varchar('contact_person', { length: 150 }).notNull(),
    mobile: varchar('mobile', { length: 20 }).notNull(),
    email: varchar('email', { length: 255 }).notNull(),
    businessType: varchar('business_type', { length: 40 }).notNull(),
    address: text('address').notNull(),
    city: varchar('city', { length: 100 }).notNull(),
    state: varchar('state', { length: 100 }).notNull(),
    pincode: varchar('pincode', { length: 6 }).notNull(),
    website: varchar('website', { length: 300 }),
    /** Years in operation, fleet size, drivers, cities, routes, categories, services. */
    business: jsonb('business').notNull(),
    /** `[{ category, count, makeModel, year, fuelType, seatingCapacity }]` */
    fleet: jsonb('fleet').notNull().default([]),
    documents: jsonb('documents').notNull().default([]),
    /** About the business, why join, operations, comments. */
    about: jsonb('about').notNull().default({}),
    /** new | contacted | converted | rejected */
    status: varchar('status', { length: 12 }).notNull().default('new'),
    notes: text('notes'),
    /** The vendor account made from it, once converted. */
    vendorId: uuid('vendor_id').references(() => vendors.id, {
      onDelete: 'set null',
    }),
    handledBy: uuid('handled_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    ipAddress: varchar('ip_address', { length: 64 }),
    ...timestamps,
  },
  (t) => [
    index('vendor_applications_status_idx').on(t.status, t.createdAt),
    index('vendor_applications_mobile_idx').on(t.mobile),
  ],
);
