import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, inArray, ne, type SQL } from 'drizzle-orm';
import { vendorScope } from '../access/data-scope.js';
import { UserPermissionsService } from '../access/user-permissions.service.js';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import {
  documents,
  drivers,
  vehicles,
  vendors,
  type DocumentRow,
} from '../database/schema.js';
import { FilesService, type UploadedBytes } from '../files/files.service.js';
import { istDate } from '../quotes/trip-days.js';
import { VendorsService } from '../vendors/vendors.service.js';
import {
  detailProblems,
  DOCUMENT_TYPES,
  OWNER_MODULE,
  OWNER_TYPES,
  type DocumentFile,
  type OwnerType,
} from './document-types.js';

export interface DocumentInput {
  type: string;
  documentNumber?: string;
  issueDate?: string;
  expiryDate?: string;
}

/** Whose documents: resolved and checked before anything is stored. */
interface Owner {
  type: OwnerType;
  vendorId: string;
  driverId: string | null;
  vehicleId: string | null;
}

/** As the vendor (only its own) or as GoCabxi staff (any vendor). */
export type Viewer = { as: 'vendor' | 'staff'; user: AuthUser };

const STATUSES = ['pending', 'verified', 'rejected', 'replaced'];

/**
 * Verification documents of vendors, drivers and vehicles. Files sit in
 * private storage; every link handed out is short-lived and audited.
 */
@Injectable()
export class DocumentsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly files: FilesService,
    private readonly vendors: VendorsService,
    private readonly permissions: UserPermissionsService,
  ) {}

  types() {
    return Object.fromEntries(
      OWNER_TYPES.map((o) => [
        o,
        Object.entries(DOCUMENT_TYPES[o]).map(([key, label]) => ({
          key,
          label,
        })),
      ]),
    );
  }

  async upload(
    viewer: Viewer,
    type: OwnerType,
    ownerId: string | null,
    input: DocumentInput,
    upload: { front?: UploadedBytes; back?: UploadedBytes },
  ) {
    const owner = await this.owner(viewer, type, ownerId, 'write');
    const problem = detailProblems(type, input, istDate(new Date()));
    if (problem) throw new BadRequestException(problem);

    const prefix = `documents/${owner.vendorId}/${type}`;
    const stored: DocumentFile[] = [];
    try {
      stored.push({
        side: 'front',
        ...(await this.files.store('document', upload.front, prefix)),
      });
      if (upload.back)
        stored.push({
          side: 'back',
          ...(await this.files.store('document', upload.back, prefix)),
        });
      const id = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(documents)
          .values({
            ownerType: type,
            vendorId: owner.vendorId,
            driverId: owner.driverId,
            vehicleId: owner.vehicleId,
            type: input.type,
            documentNumber: input.documentNumber?.trim() || null,
            issueDate: input.issueDate ?? null,
            expiryDate: input.expiryDate ?? null,
            files: stored,
            uploadedBy: viewer.user.id,
          })
          .returning({ id: documents.id });
        await recordAudit(tx, {
          action: 'documents.uploaded',
          module: OWNER_MODULE[type],
          actor: actor(viewer.user),
          entityType: 'document',
          entityId: row.id,
          newValue: { ownerType: type, type: input.type, ...ids(owner) },
        });
        return row.id;
      });
      return this.view(await this.find(id));
    } catch (error) {
      await this.files.remove(stored.map((f) => f.key));
      throw error;
    }
  }

  /** The owner's documents: current ones, or every one with `history`. */
  async list(
    viewer: Viewer,
    type: OwnerType,
    ownerId: string | null,
    history = false,
  ) {
    const owner = await this.owner(viewer, type, ownerId, 'read');
    const rows = await this.db
      .select()
      .from(documents)
      .where(
        and(
          ...this.ownerWhere(owner),
          history ? undefined : ne(documents.status, 'replaced'),
        ),
      )
      .orderBy(documents.type, desc(documents.createdAt));
    return rows.map((r) => this.view(r));
  }

  /** A five-minute link to one file of a document. Audited. */
  async fileLink(
    viewer: Viewer,
    type: OwnerType,
    ownerId: string | null,
    documentId: string,
    side: string,
  ) {
    const owner = await this.owner(viewer, type, ownerId, 'read');
    const doc = await this.ownedDocument(owner, documentId);
    const file = (doc.files as DocumentFile[]).find((f) => f.side === side);
    if (!file) throw new NotFoundException('This document has no such file');
    const link = await this.files.link(file.key, 'document');
    await recordAudit(this.db, {
      action: 'documents.viewed',
      module: OWNER_MODULE[type],
      actor: actor(viewer.user),
      entityType: 'document',
      entityId: doc.id,
      metadata: { side, as: viewer.as },
    });
    return { ...link, contentType: file.contentType };
  }

  /** The vendor takes back a document GoCabxi hasn't verified. */
  async remove(
    viewer: Viewer,
    type: OwnerType,
    ownerId: string | null,
    documentId: string,
  ) {
    const owner = await this.owner(viewer, type, ownerId, 'write');
    const doc = await this.ownedDocument(owner, documentId);
    if (doc.status === 'verified' || doc.status === 'replaced')
      throw new ConflictException(
        'A verified document stays on record; upload a new one to replace it',
      );
    await this.db.transaction(async (tx) => {
      await tx.delete(documents).where(eq(documents.id, doc.id));
      await recordAudit(tx, {
        action: 'documents.deleted',
        module: OWNER_MODULE[type],
        actor: actor(viewer.user),
        entityType: 'document',
        entityId: doc.id,
        previousValue: { type: doc.type, status: doc.status, ...ids(owner) },
      });
    });
    await this.files.remove((doc.files as DocumentFile[]).map((f) => f.key));
  }

  /** GoCabxi verifies; the verified one before it of the same type is replaced. */
  async verify(staff: AuthUser, type: OwnerType, documentId: string) {
    await this.db.transaction(async (tx) => {
      const doc = await this.lockForReview(tx, type, documentId);
      await tx
        .update(documents)
        .set({ status: 'replaced', updatedAt: new Date() })
        .where(
          and(
            ...this.ownerWhere(ownerOf(doc)),
            eq(documents.type, doc.type),
            eq(documents.status, 'verified'),
            ne(documents.id, doc.id),
          ),
        );
      await tx
        .update(documents)
        .set({
          status: 'verified',
          rejectionReason: null,
          verifiedBy: staff.id,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));
      await recordAudit(tx, {
        action: 'documents.verified',
        module: OWNER_MODULE[type],
        actor: actor(staff),
        entityType: 'document',
        entityId: doc.id,
        previousValue: { status: doc.status },
        newValue: { status: 'verified' },
      });
    });
    return this.view(await this.find(documentId));
  }

  async reject(
    staff: AuthUser,
    type: OwnerType,
    documentId: string,
    reason: string,
  ) {
    await this.db.transaction(async (tx) => {
      const doc = await this.lockForReview(tx, type, documentId);
      await tx
        .update(documents)
        .set({
          status: 'rejected',
          rejectionReason: reason.trim(),
          verifiedBy: staff.id,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));
      await recordAudit(tx, {
        action: 'documents.rejected',
        module: OWNER_MODULE[type],
        actor: actor(staff),
        entityType: 'document',
        entityId: doc.id,
        previousValue: { status: doc.status },
        newValue: { status: 'rejected' },
        reason: reason.trim(),
      });
    });
    return this.view(await this.find(documentId));
  }

  /** Staff: documents across vendors, by default those waiting for review. */
  async queue(
    staff: AuthUser,
    filter: { status?: string; ownerType?: string; vendorId?: string },
  ) {
    if (vendorScope(staff) !== 'all')
      throw new ForbiddenException('This is for GoCabxi staff');
    const status = filter.status ?? 'pending';
    if (!STATUSES.includes(status))
      throw new BadRequestException(
        `status must be one of: ${STATUSES.join(', ')}`,
      );
    if (
      filter.ownerType &&
      !OWNER_TYPES.includes(filter.ownerType as OwnerType)
    )
      throw new BadRequestException(
        'ownerType must be vendor, driver or vehicle',
      );
    if (filter.vendorId && !/^[0-9a-f-]{36}$/i.test(filter.vendorId))
      throw new BadRequestException('vendorId must be a UUID');
    // Only the kinds the staff member may see.
    const visible: OwnerType[] = [];
    for (const o of OWNER_TYPES)
      if (
        (!filter.ownerType || filter.ownerType === o) &&
        (await this.permissions.has(staff.id, `${OWNER_MODULE[o]}.view`))
      )
        visible.push(o);
    if (visible.length === 0)
      throw new ForbiddenException('You do not have permission for this');
    const rows = await this.db
      .select({ doc: documents, vendorName: vendors.displayName })
      .from(documents)
      .innerJoin(vendors, eq(vendors.id, documents.vendorId))
      .where(
        and(
          eq(documents.status, status),
          inArray(documents.ownerType, visible),
          filter.vendorId ? eq(documents.vendorId, filter.vendorId) : undefined,
        ),
      )
      .orderBy(documents.createdAt)
      .limit(500);
    return rows.map((r) => ({ ...this.view(r.doc), vendorName: r.vendorName }));
  }

  // --- Helpers ----------------------------------------------------------------------

  /**
   * Resolves and checks the owner. Vendors reach only their own; their own
   * documents need the Vendor Admin to change. Staff reach any.
   */
  private async owner(
    viewer: Viewer,
    type: OwnerType,
    ownerId: string | null,
    mode: 'read' | 'write',
  ): Promise<Owner> {
    const vendorId =
      viewer.as === 'vendor' ? this.vendors.vendorIdOf(viewer.user) : undefined;
    if (type === 'vendor') {
      const id = vendorId ?? ownerId!;
      if (
        viewer.as === 'vendor' &&
        mode === 'write' &&
        !this.vendors.isVendorAdmin(viewer.user, id)
      )
        throw new ForbiddenException(
          'Only the Vendor Admin can change vendor documents',
        );
      const [vendor] = await this.db
        .select({ id: vendors.id })
        .from(vendors)
        .where(eq(vendors.id, id));
      if (!vendor) throw new NotFoundException('Vendor not found');
      return { type, vendorId: id, driverId: null, vehicleId: null };
    }
    const table = type === 'driver' ? drivers : vehicles;
    const [row] = await this.db
      .select({ id: table.id, vendorId: table.vendorId })
      .from(table)
      .where(
        and(
          eq(table.id, ownerId!),
          vendorId ? eq(table.vendorId, vendorId) : undefined,
        ),
      );
    if (!row)
      throw new NotFoundException(
        type === 'driver' ? 'Driver not found' : 'Vehicle not found',
      );
    return {
      type,
      vendorId: row.vendorId,
      driverId: type === 'driver' ? row.id : null,
      vehicleId: type === 'vehicle' ? row.id : null,
    };
  }

  private ownerWhere(owner: Owner): SQL[] {
    return [
      eq(documents.ownerType, owner.type),
      owner.type === 'vendor'
        ? eq(documents.vendorId, owner.vendorId)
        : owner.type === 'driver'
          ? eq(documents.driverId, owner.driverId!)
          : eq(documents.vehicleId, owner.vehicleId!),
    ];
  }

  private async ownedDocument(owner: Owner, id: string) {
    const [doc] = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), ...this.ownerWhere(owner)));
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private async lockForReview(
    tx: Parameters<Parameters<Database['transaction']>[0]>[0],
    type: OwnerType,
    id: string,
  ) {
    const [doc] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.ownerType, type)))
      .for('update');
    if (!doc) throw new NotFoundException('Document not found');
    if (doc.status !== 'pending')
      throw new ConflictException(`This document is already ${doc.status}`);
    return doc;
  }

  private async find(id: string) {
    const [doc] = await this.db
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private view(d: DocumentRow) {
    const owner = d.ownerType as OwnerType;
    return {
      id: d.id,
      ownerType: owner,
      vendorId: d.vendorId,
      driverId: d.driverId,
      vehicleId: d.vehicleId,
      type: d.type,
      typeLabel: DOCUMENT_TYPES[owner][d.type] ?? d.type,
      documentNumber: d.documentNumber,
      issueDate: d.issueDate,
      expiryDate: d.expiryDate,
      files: (d.files as DocumentFile[]).map((f) => ({
        side: f.side,
        contentType: f.contentType,
        sizeBytes: f.sizeBytes,
      })),
      status: d.status,
      rejectionReason: d.rejectionReason,
      uploadedAt: d.createdAt,
      verifiedAt: d.verifiedAt,
    };
  }
}

const actor = (u: AuthUser) => ({
  userId: u.id,
  roles: u.roles.map((r) => r.key),
});

const ids = (o: Owner) => ({
  vendorId: o.vendorId,
  driverId: o.driverId,
  vehicleId: o.vehicleId,
});

const ownerOf = (d: DocumentRow): Owner => ({
  type: d.ownerType as OwnerType,
  vendorId: d.vendorId,
  driverId: d.driverId,
  vehicleId: d.vehicleId,
});
