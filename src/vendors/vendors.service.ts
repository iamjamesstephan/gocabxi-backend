import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { UserPermissionsService } from '../access/user-permissions.service.js';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  bpToPercent,
  percentToBp,
  toPaise,
  toRupees,
} from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation, pgErrorCode } from '../database/pg-errors.js';
import {
  cities,
  roles,
  serviceTypes,
  userRoles,
  users,
  vehicleCategories,
  vendorCities,
  vendorCommercialTerms,
  vendors,
  vendorServiceTypes,
  vendorStatusHistory,
  vendorVehicleCategories,
  type Vendor,
} from '../database/schema.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import {
  canVendorTransition,
  newVendorCode,
  REASON_REQUIRED,
  submissionProblems,
  VENDOR_EDITABLE,
  type VendorStatus,
} from './vendor-status.js';
import type {
  CommercialTermsDto,
  CreateVendorDto,
  RegisterVendorDto,
  UpdateVendorDto,
  VendorProfileDto,
} from './vendors.dto.js';

type Tx = PgAsyncDatabase<any, any>;

/** Fields a vendor may still change after submitting (contact details only). */
const ALWAYS_EDITABLE = ['contactName', 'email', 'alternateMobile', 'website'];

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

const maskAccount = (n?: string) => (n ? `••••${n.slice(-4)}` : n);

interface Links {
  cityIds: string[];
  serviceTypes: string[];
  vehicleCategoryIds: string[];
}

@Injectable()
export class VendorsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly userPermissions: UserPermissionsService,
  ) {}

  // --- Vendor portal -----------------------------------------------------------

  /** A signed-in user starts a vendor and becomes its Vendor Admin (VEN-ONB-001). */
  async register(user: AuthUser, body: RegisterVendorDto) {
    if (user.roles.some((r) => r.scope === 'platform')) {
      throw new ForbiddenException(
        'Platform staff create vendors from the admin portal',
      );
    }
    if (user.roles.some((r) => r.scope === 'vendor')) {
      throw new ConflictException('You already belong to a vendor');
    }
    const values = this.profileColumns(body);
    const id = await this.insertVendor(async (tx, code) => {
      const [vendor] = await tx
        .insert(vendors)
        .values({
          ...values,
          code,
          displayName: body.displayName.trim(),
          contactName:
            (body.contactName ?? user.fullName).trim() ||
            body.displayName.trim(),
          mobile: user.mobile,
          email: values.email ?? user.email,
          createdBy: user.id,
        })
        .returning({ id: vendors.id });
      await this.setLinks(tx, vendor.id, body);
      await this.assignVendorAdmin(tx, user.id, vendor.id, user.id);
      await this.history(tx, vendor.id, null, 'draft', user.id, 'Registered');
      await recordAudit(tx, {
        action: 'vendors.create',
        module: 'vendors',
        actor: actorOf(user),
        entityType: 'vendor',
        entityId: vendor.id,
        newValue: {
          code,
          displayName: body.displayName,
          source: 'self_registration',
        },
      });
      return vendor.id;
    });
    await this.userPermissions.invalidateUser(user.id);
    return this.viewById(id, { fullBank: true });
  }

  /** The vendor the signed-in user belongs to, as they see it. */
  async getOwn(user: AuthUser) {
    const vendorId = this.vendorIdOf(user);
    const isAdmin = this.isVendorAdmin(user, vendorId);
    return this.viewById(vendorId, { fullBank: isAdmin });
  }

  /**
   * The vendor edits its profile. Everything is editable while in draft or
   * rejected; after submitting only contact details are (staff change the rest).
   */
  async updateOwn(user: AuthUser, body: UpdateVendorDto) {
    const vendorId = this.vendorIdOf(user);
    if (!this.isVendorAdmin(user, vendorId)) {
      throw new ForbiddenException(
        'Only the Vendor Admin can change the profile',
      );
    }
    await this.db.transaction(async (tx) => {
      const vendor = await this.lock(tx, vendorId);
      if (!VENDOR_EDITABLE.includes(vendor.status)) {
        const locked = Object.keys(body).filter(
          (k) =>
            (body as Record<string, unknown>)[k] !== undefined &&
            !ALWAYS_EDITABLE.includes(k),
        );
        if (locked.length > 0) {
          throw new ConflictException(
            `After submitting, only contact details can be changed here. Contact GoCabxi to change: ${locked.join(', ')}`,
          );
        }
      }
      await this.applyUpdate(tx, vendor, body, user);
    });
    return this.viewById(vendorId, { fullBank: true });
  }

  /** Sends the profile for review once it is complete. */
  async submit(user: AuthUser) {
    const vendorId = this.vendorIdOf(user);
    if (!this.isVendorAdmin(user, vendorId)) {
      throw new ForbiddenException('Only the Vendor Admin can submit');
    }
    await this.db.transaction(async (tx) => {
      const vendor = await this.lock(tx, vendorId);
      if (!VENDOR_EDITABLE.includes(vendor.status)) {
        throw new ConflictException(
          `A ${vendor.status} vendor cannot be submitted`,
        );
      }
      const links = await this.links(tx, vendorId);
      const problems = submissionProblems({
        ...vendor,
        cityCount: links.cityIds.length,
        serviceCount: links.serviceTypes.length,
        vehicleCategoryCount: links.vehicleCategoryIds.length,
      });
      if (problems.length > 0) throw new BadRequestException(problems);
      await this.move(tx, vendor, 'submitted', user, 'Submitted for review');
    });
    return this.viewById(vendorId, { fullBank: true });
  }

  // --- Admin -------------------------------------------------------------------

  async list(filter: { status?: string; q?: string }) {
    const q = filter.q?.trim();
    const mobile = q ? normalizeMobile(q) : null;
    const rows = await this.db
      .select()
      .from(vendors)
      .where(
        and(
          filter.status
            ? eq(vendors.status, filter.status as VendorStatus)
            : undefined,
          q
            ? or(
                ilike(vendors.displayName, `%${q}%`),
                ilike(vendors.legalName, `%${q}%`),
                eq(vendors.code, q.toUpperCase()),
                mobile ? eq(vendors.mobile, mobile) : undefined,
              )
            : undefined,
        ),
      )
      .orderBy(desc(vendors.updatedAt))
      .limit(100);
    const links = await this.linksFor(rows.map((r) => r.id));
    return rows.map((v) => this.view(v, links.get(v.id)!, { fullBank: false }));
  }

  /** Staff view with history; full bank details only for Finance (settlements.view). */
  async getForStaff(id: string, viewer: AuthUser) {
    const fullBank =
      viewer.roles.some((r) => r.key === 'super_admin') ||
      (await this.userPermissions.has(viewer.id, 'settlements.view'));
    const vendor = await this.viewById(id, { fullBank });
    const history = await this.db
      .select()
      .from(vendorStatusHistory)
      .where(eq(vendorStatusHistory.vendorId, id))
      .orderBy(asc(vendorStatusHistory.createdAt));
    return {
      ...vendor,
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
   * Staff create a vendor (draft) for its owner, who becomes the Vendor Admin
   * and signs in with OTP on that mobile.
   */
  async createByStaff(user: AuthUser, body: CreateVendorDto) {
    const mobile = normalizeMobile(body.mobile);
    if (!mobile) {
      throw new BadRequestException(
        'mobile must include the country code, e.g. +919876543210',
      );
    }
    const values = this.profileColumns(body);
    const { id, ownerId } = await this.insertVendor(async (tx, code) => {
      const ownerId = await this.ownerFor(
        tx,
        mobile,
        body.contactName.trim(),
        user.id,
      );
      const [vendor] = await tx
        .insert(vendors)
        .values({
          ...values,
          code,
          displayName: body.displayName.trim(),
          contactName: body.contactName.trim(),
          mobile,
          createdBy: user.id,
        })
        .returning({ id: vendors.id });
      await this.setLinks(tx, vendor.id, body);
      await this.assignVendorAdmin(tx, ownerId, vendor.id, user.id);
      await this.history(
        tx,
        vendor.id,
        null,
        'draft',
        user.id,
        'Created by staff',
      );
      await recordAudit(tx, {
        action: 'vendors.create',
        module: 'vendors',
        actor: actorOf(user),
        entityType: 'vendor',
        entityId: vendor.id,
        newValue: { code, displayName: body.displayName, ownerUserId: ownerId },
      });
      return { id: vendor.id, ownerId };
    });
    await this.userPermissions.invalidateUser(ownerId);
    return this.getForStaff(id, user);
  }

  /** Staff edit any field at any status (vendors.edit); audited. */
  async updateByStaff(id: string, body: UpdateVendorDto, user: AuthUser) {
    await this.db.transaction(async (tx) => {
      const vendor = await this.lock(tx, id);
      if (vendor.status === 'deactivated') {
        throw new ConflictException('A deactivated vendor cannot be changed');
      }
      await this.applyUpdate(tx, vendor, body, user);
    });
    return this.getForStaff(id, user);
  }

  /** Review, approve, reject, activate, suspend or deactivate (VEN-ONB-008..011). */
  async changeStatus(
    id: string,
    to: VendorStatus,
    user: AuthUser,
    reason?: string,
  ) {
    await this.db.transaction(async (tx) => {
      const vendor = await this.lock(tx, id);
      if (to === 'active' && vendor.status === 'approved') {
        const [terms] = await tx
          .select({ id: vendorCommercialTerms.id })
          .from(vendorCommercialTerms)
          .where(eq(vendorCommercialTerms.vendorId, id))
          .limit(1);
        if (!terms) {
          throw new ConflictException(
            'Set commercial terms before activating the vendor',
          );
        }
      }
      await this.move(tx, vendor, to, user, reason);
    });
    return this.getForStaff(id, user);
  }

  /** A new version of the commercial terms (VEN-ONB-007); the open one is closed. */
  async setCommercialTerms(
    id: string,
    body: CommercialTermsDto,
    user: AuthUser,
  ) {
    if (body.model === 'commission' && body.commissionPercent === undefined) {
      throw new BadRequestException(
        'commissionPercent is required for commission',
      );
    }
    if (body.model === 'fixed_payout' && body.fixedPayout === undefined) {
      throw new BadRequestException('fixedPayout is required for fixed_payout');
    }
    const from = body.effectiveFrom ? new Date(body.effectiveFrom) : new Date();
    await this.db
      .transaction(async (tx) => {
        const vendor = await this.lock(tx, id);
        if (vendor.status === 'deactivated') {
          throw new ConflictException('A deactivated vendor cannot be changed');
        }
        await tx
          .update(vendorCommercialTerms)
          .set({ effectiveUntil: from })
          .where(
            and(
              eq(vendorCommercialTerms.vendorId, id),
              isNull(vendorCommercialTerms.effectiveUntil),
            ),
          );
        const [terms] = await tx
          .insert(vendorCommercialTerms)
          .values({
            vendorId: id,
            model: body.model,
            commissionBp:
              body.model === 'commission'
                ? percentToBp(body.commissionPercent!)
                : null,
            fixedPayoutPaise:
              body.model === 'fixed_payout' ? toPaise(body.fixedPayout!) : null,
            minimumPayoutPaise: toPaise(body.minimumPayout ?? 0),
            notes: body.notes?.trim() || null,
            effectiveFrom: from,
            createdBy: user.id,
          })
          .returning();
        await recordAudit(tx, {
          action: 'vendors.configure',
          module: 'vendors',
          actor: actorOf(user),
          entityType: 'vendor',
          entityId: id,
          newValue: { commercialTerms: this.termsView(terms) },
        });
      })
      .catch((error: unknown) => {
        if (pgErrorCode(error) === '23514') {
          throw new BadRequestException(
            'effectiveFrom must be after the start of the current terms',
          );
        }
        throw error;
      });
    return this.commercialTerms(id);
  }

  async commercialTerms(id: string) {
    await this.exists(id);
    const rows = await this.db
      .select()
      .from(vendorCommercialTerms)
      .where(eq(vendorCommercialTerms.vendorId, id))
      .orderBy(desc(vendorCommercialTerms.effectiveFrom));
    return rows.map((t) => this.termsView(t));
  }

  // --- Helpers -----------------------------------------------------------------

  /** The vendor id of the user's vendor role(s); 404 if they have none. */
  vendorIdOf(user: AuthUser): string {
    const role = user.roles.find((r) => r.scope === 'vendor' && r.vendorId);
    if (!role) throw new NotFoundException('You are not part of a vendor');
    return role.vendorId!;
  }

  private isVendorAdmin(user: AuthUser, vendorId: string) {
    return user.roles.some(
      (r) => r.key === 'vendor_admin' && r.vendorId === vendorId,
    );
  }

  private async move(
    tx: Tx,
    vendor: Vendor,
    to: VendorStatus,
    user: AuthUser,
    reason?: string,
  ) {
    if (!canVendorTransition(vendor.status, to)) {
      throw new ConflictException(
        `A ${vendor.status} vendor cannot become ${to}`,
      );
    }
    const text = reason?.trim() || null;
    if (REASON_REQUIRED.includes(to) && !text) {
      throw new BadRequestException('A reason is required for this change');
    }
    const now = new Date();
    await tx
      .update(vendors)
      .set({
        status: to,
        statusReason: REASON_REQUIRED.includes(to) ? text : null,
        ...(to === 'submitted' ? { submittedAt: now } : {}),
        ...(to === 'approved' ? { approvedAt: now } : {}),
      })
      .where(eq(vendors.id, vendor.id));
    await this.history(tx, vendor.id, vendor.status, to, user.id, text);
    await recordAudit(tx, {
      action:
        to === 'approved' || to === 'active'
          ? 'vendors.approve'
          : to === 'rejected'
            ? 'vendors.reject'
            : to === 'suspended' || to === 'deactivated'
              ? 'vendors.delete'
              : 'vendors.edit',
      module: 'vendors',
      actor: actorOf(user),
      entityType: 'vendor',
      entityId: vendor.id,
      previousValue: { status: vendor.status },
      newValue: { status: to },
      reason: text ?? undefined,
    });
  }

  private async applyUpdate(
    tx: Tx,
    vendor: Vendor,
    body: UpdateVendorDto,
    user: AuthUser,
  ) {
    const set: Record<string, unknown> = this.profileColumns(body);
    if (body.displayName !== undefined)
      set.displayName = body.displayName.trim();
    if (body.contactName !== undefined)
      set.contactName = body.contactName.trim();
    if (Object.keys(set).length > 0) {
      await tx.update(vendors).set(set).where(eq(vendors.id, vendor.id));
    }
    const linkChanges = await this.setLinks(tx, vendor.id, body);
    const changed: Record<string, unknown> = { ...set, ...linkChanges };
    if (Object.keys(changed).length === 0) return;
    if (changed.bank) {
      const bank = changed.bank as Record<string, string>;
      changed.bank = {
        ...bank,
        accountNumber: maskAccount(bank.accountNumber),
      };
    }
    await recordAudit(tx, {
      action: 'vendors.edit',
      module: 'vendors',
      actor: actorOf(user),
      entityType: 'vendor',
      entityId: vendor.id,
      newValue: changed,
    });
  }

  /** API profile → columns (only the fields given). */
  private profileColumns(body: VendorProfileDto) {
    const out: Record<string, unknown> = {};
    if (body.legalName !== undefined) out.legalName = body.legalName.trim();
    if (body.businessType !== undefined) out.businessType = body.businessType;
    if (body.email !== undefined) {
      const email = normalizeEmail(body.email);
      if (!email) throw new BadRequestException('email is not valid');
      out.email = email;
    }
    if (body.alternateMobile !== undefined) {
      const m = normalizeMobile(body.alternateMobile);
      if (!m)
        throw new BadRequestException(
          'alternateMobile must include the country code',
        );
      out.alternateMobile = m;
    }
    if (body.website !== undefined) out.website = body.website;
    if (body.yearsInBusiness !== undefined)
      out.yearsInBusiness = body.yearsInBusiness;
    if (body.address !== undefined)
      out.address = { country: 'India', ...body.address };
    if (body.billingAddress !== undefined) {
      out.billingAddress = { country: 'India', ...body.billingAddress };
    }
    if (body.pan !== undefined) out.pan = body.pan;
    if (body.gstin !== undefined) out.gstin = body.gstin;
    if (body.registrationNumber !== undefined) {
      out.registrationNumber = body.registrationNumber.trim();
    }
    if (body.bank !== undefined) {
      out.bank = { settlementPreference: 'bank_transfer', ...body.bank };
    }
    if (body.driverCapacity !== undefined)
      out.driverCapacity = body.driverCapacity;
    if (body.vehicleCapacity !== undefined)
      out.vehicleCapacity = body.vehicleCapacity;
    return out as Partial<typeof vendors.$inferInsert>;
  }

  /** Replaces the links given in the body; returns what changed (for the audit). */
  private async setLinks(tx: Tx, vendorId: string, body: VendorProfileDto) {
    const changed: Partial<Links> = {};
    if (body.cityIds) {
      const found = body.cityIds.length
        ? await tx
            .select({ id: cities.id })
            .from(cities)
            .where(inArray(cities.id, body.cityIds))
        : [];
      if (found.length !== body.cityIds.length) {
        throw new BadRequestException('One or more cityIds were not found');
      }
      await tx.delete(vendorCities).where(eq(vendorCities.vendorId, vendorId));
      if (found.length) {
        await tx
          .insert(vendorCities)
          .values(found.map((c) => ({ vendorId, cityId: c.id })));
      }
      changed.cityIds = body.cityIds;
    }
    if (body.serviceTypes) {
      const found = body.serviceTypes.length
        ? await tx
            .select({ id: serviceTypes.id })
            .from(serviceTypes)
            .where(inArray(serviceTypes.key, body.serviceTypes))
        : [];
      await tx
        .delete(vendorServiceTypes)
        .where(eq(vendorServiceTypes.vendorId, vendorId));
      if (found.length) {
        await tx
          .insert(vendorServiceTypes)
          .values(found.map((s) => ({ vendorId, serviceTypeId: s.id })));
      }
      changed.serviceTypes = body.serviceTypes;
    }
    if (body.vehicleCategoryIds) {
      const found = body.vehicleCategoryIds.length
        ? await tx
            .select({ id: vehicleCategories.id })
            .from(vehicleCategories)
            .where(inArray(vehicleCategories.id, body.vehicleCategoryIds))
        : [];
      if (found.length !== body.vehicleCategoryIds.length) {
        throw new BadRequestException(
          'One or more vehicleCategoryIds were not found',
        );
      }
      await tx
        .delete(vendorVehicleCategories)
        .where(eq(vendorVehicleCategories.vendorId, vendorId));
      if (found.length) {
        await tx
          .insert(vendorVehicleCategories)
          .values(found.map((v) => ({ vendorId, vehicleCategoryId: v.id })));
      }
      changed.vehicleCategoryIds = body.vehicleCategoryIds;
    }
    return changed;
  }

  private async links(db: Tx, vendorId: string): Promise<Links> {
    return (await this.linksFor([vendorId], db)).get(vendorId)!;
  }

  private async linksFor(ids: string[], db: Tx = this.db) {
    const byVendor = new Map<string, Links>(
      ids.map((id) => [
        id,
        { cityIds: [], serviceTypes: [], vehicleCategoryIds: [] },
      ]),
    );
    if (ids.length === 0) return byVendor;
    for (const r of await db
      .select()
      .from(vendorCities)
      .where(inArray(vendorCities.vendorId, ids))) {
      byVendor.get(r.vendorId)!.cityIds.push(r.cityId);
    }
    for (const r of await db
      .select({ vendorId: vendorServiceTypes.vendorId, key: serviceTypes.key })
      .from(vendorServiceTypes)
      .innerJoin(
        serviceTypes,
        eq(serviceTypes.id, vendorServiceTypes.serviceTypeId),
      )
      .where(inArray(vendorServiceTypes.vendorId, ids))
      .orderBy(asc(serviceTypes.sortOrder))) {
      byVendor.get(r.vendorId)!.serviceTypes.push(r.key);
    }
    for (const r of await db
      .select()
      .from(vendorVehicleCategories)
      .where(inArray(vendorVehicleCategories.vendorId, ids))) {
      byVendor.get(r.vendorId)!.vehicleCategoryIds.push(r.vehicleCategoryId);
    }
    return byVendor;
  }

  /** The user who owns a mobile number, created if new; staff numbers are refused. */
  private async ownerFor(
    tx: Tx,
    mobile: string,
    name: string,
    createdBy: string,
  ) {
    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.mobile, mobile), isNull(users.deletedAt)));
    if (existing) {
      const held = await tx
        .select({ scope: roles.scope })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(eq(userRoles.userId, existing.id));
      if (held.some((r) => r.scope === 'platform')) {
        throw new BadRequestException(
          'That mobile belongs to a GoCabxi staff account',
        );
      }
      if (held.some((r) => r.scope === 'vendor')) {
        throw new ConflictException('That mobile already belongs to a vendor');
      }
      return existing.id;
    }
    const [user] = await tx
      .insert(users)
      .values({ fullName: name, mobile, createdBy })
      .returning({ id: users.id });
    return user.id;
  }

  private async assignVendorAdmin(
    tx: Tx,
    userId: string,
    vendorId: string,
    by: string,
  ) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'vendor_admin'), isNull(roles.vendorId)));
    await tx
      .insert(userRoles)
      .values({ userId, roleId: role.id, vendorId, createdBy: by });
  }

  private async history(
    tx: Tx,
    vendorId: string,
    from: VendorStatus | null,
    to: VendorStatus,
    actorUserId: string,
    reason: string | null,
  ) {
    await tx.insert(vendorStatusHistory).values({
      vendorId,
      fromStatus: from,
      toStatus: to,
      actorUserId,
      reason,
    });
  }

  /** Runs an insert with a fresh vendor code, retrying on a code collision. */
  private async insertVendor<T>(
    fn: (tx: Tx, code: string) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.db.transaction((tx) => fn(tx, newVendorCode()));
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ConflictException('Could not create the vendor; try again');
  }

  private async lock(tx: Tx, id: string) {
    const [vendor] = await tx
      .select()
      .from(vendors)
      .where(eq(vendors.id, id))
      .for('update');
    if (!vendor) throw new NotFoundException('Vendor not found');
    return vendor;
  }

  private async exists(id: string) {
    const [v] = await this.db
      .select({ id: vendors.id })
      .from(vendors)
      .where(eq(vendors.id, id));
    if (!v) throw new NotFoundException('Vendor not found');
  }

  private async viewById(id: string, opts: { fullBank: boolean }) {
    const [vendor] = await this.db
      .select()
      .from(vendors)
      .where(eq(vendors.id, id));
    if (!vendor) throw new NotFoundException('Vendor not found');
    return this.view(vendor, await this.links(this.db, id), opts);
  }

  private view(v: Vendor, links: Links, opts: { fullBank: boolean }) {
    const bank = v.bank as Record<string, string> | null;
    return {
      id: v.id,
      code: v.code,
      status: v.status,
      statusReason: v.statusReason,
      receivesBookings: v.status === 'active',
      displayName: v.displayName,
      legalName: v.legalName,
      businessType: v.businessType,
      contactName: v.contactName,
      mobile: v.mobile,
      email: v.email,
      alternateMobile: v.alternateMobile,
      website: v.website,
      yearsInBusiness: v.yearsInBusiness,
      address: v.address,
      billingAddress: v.billingAddress ?? v.address,
      pan: v.pan,
      gstin: v.gstin,
      registrationNumber: v.registrationNumber,
      bank: bank && {
        ...bank,
        accountNumber: opts.fullBank
          ? bank.accountNumber
          : maskAccount(bank.accountNumber),
      },
      driverCapacity: v.driverCapacity,
      vehicleCapacity: v.vehicleCapacity,
      ...links,
      submittedAt: v.submittedAt,
      approvedAt: v.approvedAt,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  private termsView(t: typeof vendorCommercialTerms.$inferSelect) {
    return {
      id: t.id,
      model: t.model,
      commissionPercent:
        t.commissionBp === null ? null : bpToPercent(t.commissionBp),
      fixedPayout:
        t.fixedPayoutPaise === null ? null : toRupees(t.fixedPayoutPaise),
      minimumPayout: toRupees(t.minimumPayoutPaise),
      notes: t.notes,
      effectiveFrom: t.effectiveFrom,
      effectiveUntil: t.effectiveUntil,
      current:
        t.effectiveFrom <= new Date() &&
        (t.effectiveUntil === null || t.effectiveUntil > new Date()),
    };
  }
}
