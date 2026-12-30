import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { cleanHtml } from '../cms/cms-content.js';
import { randomCode } from '../coupons/coupon-rules.js';
import type { Database } from '../database/database.module.js';
import {
  enquiries,
  type FormFile,
  jobApplications,
  jobs,
  vendorApplications,
  vendors,
} from '../database/schema.js';
import {
  type FileKind,
  FilesService,
  type UploadedBytes,
} from '../files/files.service.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import {
  BOOKING_ENQUIRIES,
  type CareerApplicationDto,
  type ContactEnquiryDto,
  type JobDto,
  type ReviewApplicationDto,
  type ReviewEnquiryDto,
  type ReviewVendorApplicationDto,
  type UpdateJobDto,
  VENDOR_DOCUMENT_FIELDS,
  type VendorApplicationDto,
} from './forms.dto.js';
import { DAILY_PER_EMAIL, HONEYPOT, TurnstileService } from './spam-guard.js';

export type UploadedFields = Record<string, UploadedBytes[] | undefined>;

/** Who sent a form, for the spam checks. */
export interface Sender {
  ip?: string;
}

const PAGE_SIZE = 50;

/** The careers, contact and vendor forms on the website, and their review by staff. */
@Injectable()
export class FormsService {
  private readonly logger = new Logger('Forms');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly files: FilesService,
    private readonly turnstile: TurnstileService,
  ) {}

  // --- Jobs (Careers page) ---------------------------------------------------

  /** Open jobs, still within their deadline (IST). */
  async openJobs() {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(this.jobIsOpen())
      .orderBy(desc(jobs.publishedAt));
    return rows.map((j) => this.publicJob(j));
  }

  async openJob(slug: string) {
    const [job] = await this.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.slug, slug), this.jobIsOpen()));
    if (!job) throw new NotFoundException('Job not found');
    return this.publicJob(job);
  }

  listJobs() {
    return this.db.select().from(jobs).orderBy(desc(jobs.createdAt));
  }

  async createJob(user: AuthUser, body: JobDto) {
    const values = this.jobValues(body);
    const [job] = await this.guardSlug(() =>
      this.db
        .insert(jobs)
        .values({
          ...values,
          slug: body.slug,
          publishedAt: values.status === 'open' ? new Date() : null,
        } as typeof jobs.$inferInsert)
        .returning(),
    );
    await this.audit(user, 'careers.job_created', 'job', job.id, job);
    return job;
  }

  async updateJob(user: AuthUser, id: string, body: UpdateJobDto) {
    const current = await this.findJob(id);
    const values = this.jobValues(body);
    const [job] = await this.guardSlug(() =>
      this.db
        .update(jobs)
        .set({
          ...values,
          ...(body.slug ? { slug: body.slug } : {}),
          ...(values.status === 'open' && !current.publishedAt
            ? { publishedAt: new Date() }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .returning(),
    );
    await this.audit(user, 'careers.job_updated', 'job', id, job, current);
    return job;
  }

  async deleteJob(user: AuthUser, id: string) {
    const job = await this.findJob(id);
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(jobApplications)
      .where(eq(jobApplications.jobId, id));
    if (n > 0)
      throw new HttpException(
        'This job has applications; close it instead',
        HttpStatus.CONFLICT,
      );
    await this.db.delete(jobs).where(eq(jobs.id, id));
    await this.audit(user, 'careers.job_deleted', 'job', id, undefined, job);
  }

  // --- Public forms ----------------------------------------------------------

  async apply(
    body: CareerApplicationDto,
    upload: UploadedFields,
    sender: Sender,
  ) {
    const fake = await this.screen(body, sender);
    if (fake) return fake;
    let jobId: string | null = null;
    if (body.jobSlug) {
      const [job] = await this.db
        .select({ id: jobs.id, applyUrl: jobs.applyUrl })
        .from(jobs)
        .where(and(eq(jobs.slug, body.jobSlug), this.jobIsOpen()));
      if (!job) throw new BadRequestException('This job is no longer open');
      jobId = job.id;
    }
    const { email, mobile } = this.contact(body);
    await this.dailyLimit(jobApplications, email);
    if (!upload.resume?.[0])
      throw new BadRequestException('Attach your resume (PDF)');
    const reference = randomCode('JOB-');
    const [resume] = await this.storeFiles(`forms/careers/${reference}`, [
      ['resume', 'resume', upload.resume[0]],
    ]);
    try {
      await this.db.insert(jobApplications).values({
        reference,
        jobId,
        fullName: body.fullName.trim(),
        email,
        mobile,
        experience: body.experience.trim(),
        currentLocation: body.currentLocation.trim(),
        coverLetter: body.coverLetter?.trim() || null,
        linkedinUrl: body.linkedinUrl ?? null,
        portfolioUrl: body.portfolioUrl ?? null,
        resume,
        consentAt: new Date(),
        ipAddress: sender.ip ?? null,
      });
    } catch (error) {
      await this.files.remove([resume.key]);
      throw error;
    }
    return this.received(reference);
  }

  async contactUs(
    body: ContactEnquiryDto,
    upload: UploadedFields,
    sender: Sender,
  ) {
    const fake = await this.screen(body, sender);
    if (fake) return fake;
    const { email, mobile } = this.contact(body);
    if (BOOKING_ENQUIRIES.includes(body.type) && !body.bookingReference)
      throw new BadRequestException(
        'Booking ID is required for this enquiry type',
      );
    await this.dailyLimit(enquiries, email);
    const reference = randomCode('ENQ-');
    const file = upload.attachment?.[0];
    const [attachment] = file
      ? await this.storeFiles(`forms/contact/${reference}`, [
          ['attachment', 'document', file],
        ])
      : [];
    try {
      await this.db.insert(enquiries).values({
        reference,
        type: body.type,
        fullName: body.fullName.trim(),
        mobile,
        email,
        bookingReference: body.bookingReference?.toUpperCase() ?? null,
        subject: body.subject.trim(),
        message: body.message.trim(),
        attachment: attachment ?? null,
        consentAt: new Date(),
        ipAddress: sender.ip ?? null,
      });
    } catch (error) {
      await this.files.remove([attachment?.key]);
      throw error;
    }
    return this.received(reference);
  }

  async applyAsVendor(
    body: VendorApplicationDto,
    upload: UploadedFields,
    sender: Sender,
  ) {
    const fake = await this.screen(body, sender);
    if (fake) return fake;
    const { email, mobile } = this.contact(body);
    await this.dailyLimit(vendorApplications, email);
    const reference = randomCode('VEN-');
    const documents = await this.storeFiles(
      `forms/vendors/${reference}`,
      VENDOR_DOCUMENT_FIELDS.flatMap((field) =>
        (upload[field] ?? []).map(
          (f) => [field, 'document', f] as [string, FileKind, UploadedBytes],
        ),
      ),
    );
    try {
      await this.db.insert(vendorApplications).values({
        reference,
        companyName: body.companyName.trim(),
        contactPerson: body.contactPerson.trim(),
        mobile,
        email,
        businessType: body.businessType,
        address: body.address.trim(),
        city: body.city.trim(),
        state: body.state.trim(),
        pincode: body.pincode,
        website: body.website ?? null,
        business: {
          yearsInOperation: body.yearsInOperation ?? null,
          fleetSize: body.fleetSize ?? null,
          driverCount: body.driverCount ?? null,
          serviceCities: body.serviceCities ?? [],
          serviceRoutes: body.serviceRoutes?.trim() || null,
          vehicleCategories: body.vehicleCategories ?? [],
          airportService: body.airportService ?? false,
          outstationService: body.outstationService ?? false,
          localRental: body.localRental ?? false,
          roundTrip: body.roundTrip ?? false,
        },
        fleet: (body.fleet ?? []).map((f) =>
          Object.assign<Record<string, unknown>, object>({}, f),
        ),
        documents,
        about: {
          aboutBusiness: body.aboutBusiness?.trim() || null,
          whyJoin: body.whyJoin?.trim() || null,
          operationsDetails: body.operationsDetails?.trim() || null,
          comments: body.comments?.trim() || null,
        },
        consentAt: new Date(),
        ipAddress: sender.ip ?? null,
      });
    } catch (error) {
      await this.files.remove(documents.map((d) => d.key));
      throw error;
    }
    return this.received(reference);
  }

  // --- Staff review ----------------------------------------------------------

  async applications(filter: {
    jobId?: string;
    status?: string;
    q?: string;
    page?: number;
  }) {
    const where = and(
      filter.jobId === 'general'
        ? isNull(jobApplications.jobId)
        : filter.jobId
          ? eq(jobApplications.jobId, filter.jobId)
          : undefined,
      filter.status ? eq(jobApplications.status, filter.status) : undefined,
      this.search(filter.q, [
        jobApplications.reference,
        jobApplications.fullName,
        jobApplications.email,
        jobApplications.mobile,
      ]),
    );
    return this.paged(
      this.db
        .select({
          application: jobApplications,
          jobTitle: jobs.title,
          jobSlug: jobs.slug,
        })
        .from(jobApplications)
        .leftJoin(jobs, eq(jobs.id, jobApplications.jobId))
        .where(where)
        .orderBy(desc(jobApplications.createdAt))
        .$dynamic(),
      this.db.select({ n: count() }).from(jobApplications).where(where),
      filter.page,
      (r) => ({
        ...this.withoutKeys(r.application),
        job: r.jobTitle ? { title: r.jobTitle, slug: r.jobSlug } : null,
      }),
    );
  }

  async reviewApplication(
    user: AuthUser,
    id: string,
    body: ReviewApplicationDto,
  ) {
    return this.review(
      user,
      jobApplications,
      id,
      body,
      'careers',
      'application',
    );
  }

  async resumeLink(user: AuthUser, id: string) {
    const [row] = await this.db
      .select()
      .from(jobApplications)
      .where(eq(jobApplications.id, id));
    if (!row) throw new NotFoundException('Application not found');
    await this.audit(user, 'careers.resume_viewed', 'job_application', id);
    return this.files.link((row.resume as FormFile).key, 'resume');
  }

  async enquiryList(filter: {
    type?: string;
    status?: string;
    q?: string;
    page?: number;
  }) {
    const where = and(
      filter.type ? eq(enquiries.type, filter.type) : undefined,
      filter.status ? eq(enquiries.status, filter.status) : undefined,
      this.search(filter.q, [
        enquiries.reference,
        enquiries.fullName,
        enquiries.email,
        enquiries.mobile,
        enquiries.bookingReference,
        enquiries.subject,
      ]),
    );
    return this.paged(
      this.db
        .select()
        .from(enquiries)
        .where(where)
        .orderBy(desc(enquiries.createdAt))
        .$dynamic(),
      this.db.select({ n: count() }).from(enquiries).where(where),
      filter.page,
      (r) => this.withoutKeys(r),
    );
  }

  async reviewEnquiry(user: AuthUser, id: string, body: ReviewEnquiryDto) {
    return this.review(user, enquiries, id, body, 'support', 'enquiry', {
      resolvedAt: body.status === 'resolved' ? new Date() : undefined,
    });
  }

  async enquiryAttachment(user: AuthUser, id: string) {
    const [row] = await this.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.id, id));
    if (!row) throw new NotFoundException('Enquiry not found');
    if (!row.attachment)
      throw new NotFoundException('This enquiry has no attachment');
    await this.audit(user, 'support.enquiry_file_viewed', 'enquiry', id);
    return this.files.link((row.attachment as FormFile).key, 'document');
  }

  async vendorApplicationList(filter: {
    status?: string;
    q?: string;
    page?: number;
  }) {
    const where = and(
      filter.status ? eq(vendorApplications.status, filter.status) : undefined,
      this.search(filter.q, [
        vendorApplications.reference,
        vendorApplications.companyName,
        vendorApplications.contactPerson,
        vendorApplications.email,
        vendorApplications.mobile,
        vendorApplications.city,
      ]),
    );
    return this.paged(
      this.db
        .select()
        .from(vendorApplications)
        .where(where)
        .orderBy(desc(vendorApplications.createdAt))
        .$dynamic(),
      this.db.select({ n: count() }).from(vendorApplications).where(where),
      filter.page,
      (r) => this.withoutKeys(r),
    );
  }

  async reviewVendorApplication(
    user: AuthUser,
    id: string,
    body: ReviewVendorApplicationDto,
  ) {
    if (body.vendorId) {
      const [vendor] = await this.db
        .select({ id: vendors.id })
        .from(vendors)
        .where(eq(vendors.id, body.vendorId));
      if (!vendor) throw new BadRequestException('Vendor not found');
    }
    return this.review(
      user,
      vendorApplications,
      id,
      { status: body.status, notes: body.notes },
      'vendors',
      'vendor_application',
      { vendorId: body.vendorId },
    );
  }

  async vendorDocumentLink(user: AuthUser, id: string, index: number) {
    const [row] = await this.db
      .select()
      .from(vendorApplications)
      .where(eq(vendorApplications.id, id));
    if (!row) throw new NotFoundException('Vendor application not found');
    const file = (row.documents as FormFile[])[index];
    if (!file) throw new NotFoundException('Document not found');
    await this.audit(
      user,
      'vendors.application_file_viewed',
      'vendor_application',
      id,
    );
    return this.files.link(file.key, 'document');
  }

  // --- Helpers ---------------------------------------------------------------

  /**
   * Turnstile when enabled, then the honeypot. A bot that filled the honeypot
   * is told its form was received, so it learns nothing; nothing is stored.
   */
  private async screen(
    body: { turnstileToken?: string; [HONEYPOT]?: string },
    sender: Sender,
  ) {
    await this.turnstile.check(body.turnstileToken, sender.ip);
    if (body[HONEYPOT]?.trim()) {
      this.logger.warn(
        `Dropped a form that filled the honeypot (IP ${sender.ip ?? 'unknown'})`,
      );
      return this.received(randomCode('REF-'));
    }
    return null;
  }

  private contact(body: { email: string; mobile: string }) {
    const email = normalizeEmail(body.email);
    if (!email) throw new BadRequestException('email must be an email address');
    const digits = body.mobile.replace(/[\s\-()]/g, '');
    const mobile = normalizeMobile(
      /^\d{10}$/.test(digits) ? `+91${digits}` : digits,
    );
    if (!mobile) throw new BadRequestException('mobile must be a phone number');
    return { email, mobile };
  }

  private async dailyLimit(
    table:
      typeof jobApplications | typeof enquiries | typeof vendorApplications,
    email: string,
  ) {
    const t = table as typeof enquiries;
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(t)
      .where(
        and(eq(t.email, email), gt(t.createdAt, sql`now() - interval '1 day'`)),
      );
    if (n >= DAILY_PER_EMAIL)
      throw new HttpException(
        'You have sent this form several times today. Please try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  /** Stores files; if one fails, removes those already stored. */
  private async storeFiles(
    prefix: string,
    list: [field: string, kind: FileKind, file: UploadedBytes][],
  ): Promise<FormFile[]> {
    const stored: FormFile[] = [];
    try {
      for (const [field, kind, file] of list) {
        const s = await this.files.store(kind, file, prefix);
        stored.push({ field, ...s });
      }
    } catch (error) {
      await this.files.remove(stored.map((s) => s.key));
      throw error;
    }
    return stored;
  }

  private received(reference: string) {
    return {
      reference,
      message:
        'Thank you. We have received your details and will get back to you soon.',
    };
  }

  private async review(
    user: AuthUser,
    table:
      typeof jobApplications | typeof enquiries | typeof vendorApplications,
    id: string,
    body: { status?: string; notes?: string },
    module: 'careers' | 'support' | 'vendors',
    entity: string,
    extra: Record<string, unknown> = {},
  ) {
    const t = table as typeof enquiries;
    const [current] = await this.db.select().from(t).where(eq(t.id, id));
    if (!current) throw new NotFoundException('Submission not found');
    const changes = Object.fromEntries(
      Object.entries({
        status: body.status,
        notes: body.notes,
        ...extra,
        ...(module === 'careers' ? {} : { handledBy: user.id }),
      }).filter(([, v]) => v !== undefined),
    );
    const [row] = await this.db
      .update(t)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(t.id, id))
      .returning();
    await this.audit(
      user,
      `${module}.${entity}_reviewed`,
      entity,
      id,
      { status: row.status },
      { status: current.status },
    );
    return this.withoutKeys(row);
  }

  /** Storage keys stay internal: staff open files through the link endpoints. */
  private withoutKeys<T extends Record<string, unknown>>(row: T) {
    const strip = (f: unknown) => {
      if (!f || typeof f !== 'object') return f;
      const { key: _key, ...rest } = f as FormFile;
      return rest;
    };
    const out: Record<string, unknown> = { ...row };
    for (const k of ['resume', 'attachment'])
      if (k in out) out[k] = strip(out[k]);
    if (Array.isArray(out.documents))
      out.documents = (out.documents as unknown[]).map(strip);
    delete out.ipAddress;
    return out;
  }

  private async paged<R>(
    query: { limit: (n: number) => { offset: (n: number) => Promise<R[]> } },
    total: Promise<{ n: number }[]>,
    page = 1,
    map: (r: R) => unknown,
  ) {
    const [rows, [{ n }]] = await Promise.all([
      query.limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE),
      total,
    ]);
    return { items: rows.map(map), page, pageSize: PAGE_SIZE, total: n };
  }

  private search(
    q: string | undefined,
    columns: Parameters<typeof ilike>[0][],
  ) {
    const term = q?.trim();
    if (!term) return undefined;
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return or(...columns.map((c) => ilike(c, like))) as SQL;
  }

  private jobIsOpen() {
    return and(
      eq(jobs.status, 'open'),
      or(
        isNull(jobs.deadline),
        sql`${jobs.deadline} >= (now() at time zone 'Asia/Kolkata')::date`,
      ),
    );
  }

  private publicJob(j: typeof jobs.$inferSelect) {
    const { status: _s, createdAt: _c, updatedAt: _u, ...rest } = j;
    return rest;
  }

  private jobValues(body: UpdateJobDto) {
    const html = (v?: string) => (v === undefined ? undefined : cleanHtml(v));
    return Object.fromEntries(
      Object.entries({
        title: body.title?.trim(),
        department: body.department?.trim(),
        location: body.location?.trim(),
        employmentType: body.employmentType,
        experience: body.experience,
        description: html(body.description),
        responsibilities: html(body.responsibilities),
        requirements: html(body.requirements),
        qualifications: html(body.qualifications),
        skills: body.skills?.map((s) => s.trim()).filter(Boolean),
        salaryRange: body.salaryRange,
        deadline: body.deadline,
        status: body.status,
        applyUrl: body.applyUrl,
      }).filter(([, v]) => v !== undefined),
    ) as Partial<typeof jobs.$inferInsert>;
  }

  private async findJob(id: string) {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  private async guardSlug<T>(run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      const code =
        (error as { code?: string; cause?: { code?: string } }).cause?.code ??
        (error as { code?: string }).code;
      if (code === '23505')
        throw new HttpException(
          'A job with this slug already exists',
          HttpStatus.CONFLICT,
        );
      throw error;
    }
  }

  private audit(
    user: AuthUser,
    action: string,
    entityType: string,
    entityId: string,
    newValue?: unknown,
    previousValue?: unknown,
  ) {
    return recordAudit(this.db, {
      action,
      module: action.split('.')[0] as 'careers',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType,
      entityId,
      newValue,
      previousValue,
    });
  }
}
