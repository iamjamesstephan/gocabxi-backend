import type { INestApplication } from '@nestjs/common';
import { STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  enquiries,
  jobApplications,
  roles,
  userRoles,
  users,
} from '../src/database/schema.js';
import {
  createTestApp,
  fastHasher,
  FakeSms,
  memoryStorage,
} from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n',
);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);

describe('Website forms (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  const storage = memoryStorage();
  let admin: string;
  let support: string;
  let marketing: string;
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const staff = async (mobile: string, roleKey: string) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName: roleKey,
        mobile,
        passwordHash: await fastHasher.hash(PASSWORD),
      })
      .returning({ id: users.id });
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, roleKey), isNull(roles.vendorId)));
    await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: mobile, password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  };
  /** A multipart careers application. */
  const application = (fields: Record<string, string>, resume?: Buffer) => {
    const req = http().post('/api/v1/forms/careers');
    for (const [k, v] of Object.entries({
      fullName: 'Anitha R',
      email: 'anitha@example.com',
      mobile: '98765 43210',
      experience: '3 years',
      currentLocation: 'Chennai',
      consent: 'true',
      ...fields,
    }))
      void req.field(k, v);
    if (resume) void req.attach('resume', resume, 'resume.pdf');
    return req;
  };
  const contact = (extra: object = {}) => ({
    fullName: 'Ravi Kumar',
    mobile: '+919812345678',
    email: 'ravi@example.com',
    type: 'general',
    subject: 'Corporate tie-up',
    message: 'We need 20 cabs a month.',
    consent: true,
    ...extra,
  });

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [STORAGE_MODULE_OPTIONS, storage.options],
    ]));
    admin = await staff('+919000004101', 'admin');
    support = await staff('+919000004102', 'customer_support');
    marketing = await staff('+919000004103', 'marketing');
  });

  afterAll(async () => {
    await close();
  });

  it('tells the website the form choices and spam settings', async () => {
    const res = await http().get('/api/v1/forms/options').expect(200);
    expect(res.body).toMatchObject({
      turnstileRequired: false,
      honeypotField: 'faxNumber',
      maxFileMb: 5,
      enquiryTypes: { booking_support: 'Booking Support' },
      businessTypes: { private_limited: 'Private Limited' },
    });
  });

  let jobId: string;
  it('shows only open jobs within their deadline', async () => {
    const created = await http()
      .post('/api/v1/admin/careers/jobs')
      .set(auth(admin))
      .send({
        slug: 'operations-executive-chennai',
        title: 'Operations Executive',
        department: 'Operations',
        location: 'Chennai',
        employmentType: 'full_time',
        description: '<p>Run dispatch<script>x()</script></p>',
        skills: ['Tamil', 'English'],
      })
      .expect(201);
    jobId = created.body.id;
    expect(created.body).toMatchObject({
      status: 'draft',
      description: '<p>Run dispatch</p>',
    });
    await http()
      .get('/api/v1/careers/jobs/operations-executive-chennai')
      .expect(404);
    await http()
      .patch(`/api/v1/admin/careers/jobs/${jobId}`)
      .set(auth(admin))
      .send({ status: 'open' })
      .expect(200);
    await http()
      .post('/api/v1/admin/careers/jobs')
      .set(auth(admin))
      .send({
        slug: 'old-role',
        title: 'Old role',
        department: 'Ops',
        location: 'Chennai',
        employmentType: 'contract',
        status: 'open',
        deadline: '2026-01-31',
      })
      .expect(201);
    const list = await http().get('/api/v1/careers/jobs').expect(200);
    expect(list.body.map((j: any) => j.slug)).toEqual([
      'operations-executive-chennai',
    ]);
    expect(list.body[0]).not.toHaveProperty('status');
    const dup = await http()
      .post('/api/v1/admin/careers/jobs')
      .set(auth(admin))
      .send({
        slug: 'old-role',
        title: 'x',
        department: 'x',
        location: 'x',
        employmentType: 'contract',
      })
      .expect(409);
    expect(dup.body.code).toBe('JOB_SLUG_TAKEN');
    await http()
      .post('/api/v1/admin/careers/jobs')
      .set(auth(marketing))
      .send({
        slug: 'x',
        title: 'x',
        department: 'x',
        location: 'x',
        employmentType: 'contract',
      })
      .expect(403);
  });

  it('takes job applications with a PDF resume, kept private', async () => {
    const res = await application(
      { jobSlug: 'operations-executive-chennai' },
      PDF,
    ).expect(201);
    expect(res.body.reference).toMatch(/^JOB-[A-Z0-9]{6}$/);
    await application({}, PDF).expect(201); // general application

    const noResume = await application({ email: 'b@example.com' }).expect(400);
    expect(noResume.body.code).toBe('RESUME_REQUIRED');
    const png = await application({ email: 'c@example.com' }, PNG).expect(415);
    expect(png.body).toMatchObject({
      code: 'INVALID_FILE_TYPE',
      message: 'Resumes must be PDF',
    });
    const closed = await application({ jobSlug: 'old-role' }, PDF).expect(400);
    expect(closed.body.code).toBe('JOB_CLOSED');
    const noConsent = await application({ consent: 'false' }, PDF).expect(400);
    expect(noConsent.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: ['consent is required'],
    });

    const list = await http()
      .get(`/api/v1/admin/careers/applications?jobId=${jobId}`)
      .set(auth(admin))
      .expect(200);
    expect(list.body.total).toBe(1);
    const [app1] = list.body.items;
    expect(app1).toMatchObject({
      reference: res.body.reference,
      mobile: '+919876543210',
      status: 'new',
      job: { title: 'Operations Executive' },
      resume: { field: 'resume', contentType: 'application/pdf' },
    });
    expect(app1.resume).not.toHaveProperty('key');
    expect(app1).not.toHaveProperty('ipAddress');
    const general = await http()
      .get('/api/v1/admin/careers/applications?jobId=general')
      .set(auth(admin))
      .expect(200);
    expect(general.body.total).toBe(1);

    const link = await http()
      .get(`/api/v1/admin/careers/applications/${app1.id}/resume`)
      .set(auth(admin))
      .expect(200);
    expect(link.body.url).toMatch(/^https:\/\/files\.test\/f/);
    const reviewed = await http()
      .patch(`/api/v1/admin/careers/applications/${app1.id}`)
      .set(auth(admin))
      .send({ status: 'shortlisted', notes: 'Call on Monday' })
      .expect(200);
    expect(reviewed.body).toMatchObject({
      status: 'shortlisted',
      notes: 'Call on Monday',
    });
    const audits = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, app1.id));
    expect(audits.map((a) => a.action).sort()).toEqual([
      'careers.application_reviewed',
      'careers.resume_viewed',
    ]);
    await http()
      .get('/api/v1/admin/careers/applications')
      .set(auth(marketing))
      .expect(403);
    const keep = await http()
      .delete(`/api/v1/admin/careers/jobs/${jobId}`)
      .set(auth(admin))
      .expect(409);
    expect(keep.body.code).toBe('JOB_HAS_APPLICATIONS');
  });

  it('quietly drops forms that fill the honeypot', async () => {
    const [{ n: before }] = await db
      .select({ n: count() })
      .from(jobApplications);
    const res = await application(
      { email: 'bot@example.com', faxNumber: 'spam' },
      PDF,
    ).expect(201);
    expect(res.body.reference).toMatch(/^REF-/);
    const [{ n: after }] = await db
      .select({ n: count() })
      .from(jobApplications);
    expect(after).toBe(before);
  });

  it('takes Contact Us enquiries, as JSON or with an attachment, up to 5 a day per email', async () => {
    const booking = await http()
      .post('/api/v1/forms/contact')
      .send(contact({ type: 'refund' }))
      .expect(400);
    expect(booking.body.code).toBe('BOOKING_REFERENCE_REQUIRED');
    const json = await http()
      .post('/api/v1/forms/contact')
      .send(contact({ type: 'refund', bookingReference: 'gcx-7kq4m2' }))
      .expect(201);
    expect(json.body.reference).toMatch(/^ENQ-/);
    await http()
      .post('/api/v1/forms/contact')
      .field('fullName', 'Ravi Kumar')
      .field('mobile', '9812345678')
      .field('email', 'RAVI@example.com')
      .field('type', 'feedback')
      .field('subject', 'Driver was great')
      .field('message', 'Thanks')
      .field('consent', 'true')
      .attach('attachment', PNG, 'photo.png')
      .expect(201);
    for (let i = 0; i < 3; i++)
      await http().post('/api/v1/forms/contact').send(contact()).expect(201);
    const limited = await http()
      .post('/api/v1/forms/contact')
      .send(contact())
      .expect(429);
    expect(limited.body.code).toBe('FORM_DAILY_LIMIT');

    const list = await http()
      .get('/api/v1/admin/enquiries?type=refund')
      .set(auth(support))
      .expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({
        bookingReference: 'GCX-7KQ4M2',
        status: 'new',
        email: 'ravi@example.com',
      }),
    ]);
    const withFile = await http()
      .get('/api/v1/admin/enquiries?type=feedback')
      .set(auth(support))
      .expect(200);
    const id = withFile.body.items[0].id;
    expect(withFile.body.items[0].attachment).toEqual({
      field: 'attachment',
      contentType: 'image/png',
      sizeBytes: PNG.length,
    });
    await http()
      .get(`/api/v1/admin/enquiries/${id}/attachment`)
      .set(auth(support))
      .expect(200);
    const done = await http()
      .patch(`/api/v1/admin/enquiries/${id}`)
      .set(auth(support))
      .send({ status: 'resolved' })
      .expect(200);
    expect(done.body.status).toBe('resolved');
    const [row] = await db.select().from(enquiries).where(eq(enquiries.id, id));
    expect(row.resolvedAt).not.toBeNull();
    expect(row.handledBy).not.toBeNull();
    const bad = await http()
      .get('/api/v1/admin/enquiries?status=closed')
      .set(auth(support))
      .expect(400);
    expect(bad.body.code).toBe('INVALID_STATUS');
    await http()
      .get('/api/v1/admin/enquiries')
      .set(auth(marketing))
      .expect(403);
  });

  it('takes vendor applications with fleet details and documents', async () => {
    const res = await http()
      .post('/api/v1/forms/vendor')
      .field('companyName', 'Sri Travels')
      .field('contactPerson', 'S. Murugan')
      .field('mobile', '+91 98400 12345')
      .field('email', 'contact@sritravels.in')
      .field('businessType', 'proprietorship')
      .field('address', '4 Mount Road')
      .field('city', 'Chennai')
      .field('state', 'Tamil Nadu')
      .field('pincode', '600002')
      .field('fleetSize', '12')
      .field('serviceCities', 'Chennai, Vellore')
      .field('airportService', 'true')
      .field(
        'fleet',
        JSON.stringify([
          { category: 'Sedan', count: 8, makeModel: 'Toyota Etios' },
        ]),
      )
      .field('whyJoin', 'More outstation trips')
      .field('consent', 'true')
      .attach('gst_certificate', PDF, 'gst.pdf')
      .expect(201);
    expect(res.body.reference).toMatch(/^VEN-/);
    const badFleet = await http()
      .post('/api/v1/forms/vendor')
      .send({
        companyName: 'x',
        contactPerson: 'x',
        mobile: '+919840012346',
        email: 'x@example.com',
        businessType: 'llp',
        address: 'x',
        city: 'x',
        state: 'x',
        pincode: '600002',
        fleet: [{ category: 'SUV', count: 0 }],
        consent: true,
      })
      .expect(400);
    expect(badFleet.body.code).toBe('VALIDATION_FAILED');

    const list = await http()
      .get('/api/v1/admin/vendor-applications?q=sri')
      .set(auth(admin))
      .expect(200);
    const [v] = list.body.items;
    expect(v).toMatchObject({
      companyName: 'Sri Travels',
      mobile: '+919840012345',
      business: {
        fleetSize: 12,
        serviceCities: ['Chennai', 'Vellore'],
        airportService: true,
        localRental: false,
      },
      fleet: [{ category: 'Sedan', count: 8, makeModel: 'Toyota Etios' }],
      documents: [{ field: 'gst_certificate', contentType: 'application/pdf' }],
      about: { whyJoin: 'More outstation trips' },
    });
    await http()
      .get(`/api/v1/admin/vendor-applications/${v.id}/documents/0`)
      .set(auth(admin))
      .expect(200);
    await http()
      .get(`/api/v1/admin/vendor-applications/${v.id}/documents/1`)
      .set(auth(admin))
      .expect(404);
    const contacted = await http()
      .patch(`/api/v1/admin/vendor-applications/${v.id}`)
      .set(auth(admin))
      .send({ status: 'contacted', notes: 'Visit on Friday' })
      .expect(200);
    expect(contacted.body.status).toBe('contacted');
    await http()
      .patch(`/api/v1/admin/vendor-applications/${v.id}`)
      .set(auth(marketing))
      .send({ status: 'converted' })
      .expect(403);
  });
});
