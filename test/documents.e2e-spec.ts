import type { INestApplication } from '@nestjs/common';
import { STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  roles,
  userRoles,
  users,
  vehicleCategories,
  vendors,
  vendorVehicleCategories,
} from '../src/database/schema.js';
import { istDate } from '../src/quotes/trip-days.js';
import {
  createTestApp,
  fastHasher,
  FakeSms,
  memoryStorage,
} from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const FUTURE = istDate(new Date(Date.now() + 700 * 86_400_000));
const PAST = istDate(new Date(Date.now() - 2 * 86_400_000));

// Real file signatures: the type is read from the bytes, not the name.
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32, 2),
]);

describe('Documents and photos (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  const storage = memoryStorage();
  let superAdmin: string;
  let ops: string;
  let customer: string;
  let vendorToken: string;
  let otherVendor: string;
  let vendorId: string;
  let driverId: string;
  let vehicleId: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) =>
      http().delete(url).set('Authorization', `Bearer ${token}`),
  });
  /** multipart upload: fields plus `file` (and `back`). */
  const upload = (
    token: string,
    url: string,
    fields: Record<string, string>,
    front: Buffer | null = PDF,
    back?: Buffer,
    method: 'post' | 'put' = 'post',
  ) => {
    let req = http()[method](url).set('Authorization', `Bearer ${token}`);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    if (front) req = req.attach('file', front, 'scan.bin');
    if (back) req = req.attach('back', back, 'back.bin');
    return req;
  };
  const otpSignIn = async (mobile: string, fullName?: string) => {
    await http().post('/api/v1/auth/otp/request').send({ mobile }).expect(200);
    const res = await http()
      .post('/api/v1/auth/otp/verify')
      .send({ mobile, code: sms.lastCodeFor(mobile), fullName })
      .expect(200);
    return res.body.accessToken as string;
  };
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
  const vendorAdmin = async (code: string, mobile: string) => {
    const [owner] = await db
      .insert(users)
      .values({ fullName: 'Owner', mobile })
      .returning({ id: users.id });
    const [vendor] = await db
      .insert(vendors)
      .values({
        code,
        displayName: code,
        contactName: 'Owner',
        mobile,
        status: 'active',
        approvedAt: new Date(),
      })
      .returning({ id: vendors.id });
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'vendor_admin'), isNull(roles.vendorId)));
    await db
      .insert(userRoles)
      .values({ userId: owner.id, roleId: role.id, vendorId: vendor.id });
    return { id: vendor.id, token: await otpSignIn(mobile) };
  };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [STORAGE_MODULE_OPTIONS, storage.options],
    ]));
    superAdmin = await staff('+919000002101', 'super_admin');
    ops = await staff('+919000002102', 'operations_executive');
    customer = await otpSignIn('+919000002110', 'Ravi Kumar');
    const mine = await vendorAdmin('VND-DOCS01', '+919000002120');
    vendorId = mine.id;
    vendorToken = mine.token;
    otherVendor = (await vendorAdmin('VND-DOCS02', '+919000002121')).token;
    const [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    await db
      .insert(vendorVehicleCategories)
      .values({ vendorId, vehicleCategoryId: sedan });
    driverId = (
      await as(vendorToken)
        .post('/api/v1/vendor/drivers', {
          fullName: 'Driver',
          mobile: '+919000002130',
          licenseNumber: 'TN0120110002100',
          licenseCategory: 'LMV-TR',
          licenseExpiry: FUTURE,
        })
        .expect((r) => {
          if (r.status !== 201) throw new Error(JSON.stringify(r.body));
        })
    ).body.id;
    vehicleId = (
      await as(vendorToken)
        .post('/api/v1/vendor/vehicles', {
          registrationNumber: 'TN01AB2100',
          make: 'Toyota',
          model: 'Etios',
          vehicleCategoryId: sedan,
          fuelType: 'diesel',
          seatingCapacity: 4,
          insuranceExpiry: FUTURE,
          permitExpiry: FUTURE,
          fitnessExpiry: FUTURE,
        })
        .expect((r) => {
          if (r.status !== 201) throw new Error(JSON.stringify(r.body));
        })
    ).body.id;
  });

  afterAll(async () => {
    await close();
  });

  it('lists the document types for the upload forms', async () => {
    const res = await as(vendorToken).get('/api/v1/document-types').expect(200);
    expect(res.body.vehicle.map((t: any) => t.key)).toEqual([
      'rc',
      'insurance',
      'permit',
      'fitness',
      'puc',
      'other',
    ]);
    expect(res.body.vendor[1]).toEqual({
      key: 'gst_certificate',
      label: 'GST Certificate',
    });
  });

  let gst: string;
  it('stores the vendor’s own documents privately, behind short links', async () => {
    const res = await upload(vendorToken, '/api/v1/vendor/documents', {
      type: 'gst_certificate',
      documentNumber: '33ABCDE1234F1Z5',
    }).expect(201);
    gst = res.body.id;
    expect(res.body).toMatchObject({
      ownerType: 'vendor',
      vendorId,
      type: 'gst_certificate',
      typeLabel: 'GST Certificate',
      status: 'pending',
      files: [{ side: 'front', contentType: 'application/pdf' }],
    });
    // Stored under the vendor with a random name; the client's name isn't used.
    const [key] = storage.disk.keys();
    expect(key).toMatch(
      new RegExp(`^documents/${vendorId}/vendor/[0-9a-f-]{36}\\.pdf$`),
    );
    expect(await storage.disk.getBuffer(key)).toEqual(PDF);
    expect(JSON.stringify(res.body)).not.toContain(key);

    const link = await as(vendorToken)
      .get(`/api/v1/vendor/documents/${gst}/files/front`)
      .expect(200);
    expect(link.body).toMatchObject({
      url: expect.stringMatching(/^https:\/\/files\.test\/f\?/),
      contentType: 'application/pdf',
    });
    expect(
      new Date(link.body.expiresAt).getTime() - Date.now(),
    ).toBeLessThanOrEqual(5 * 60_000);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'documents.viewed'));
    expect(audit).toMatchObject({ entityId: gst, module: 'vendors' });

    // Another vendor and a customer see none of it.
    expect(
      (await as(otherVendor).get('/api/v1/vendor/documents').expect(200)).body,
    ).toEqual([]);
    await as(otherVendor)
      .get(`/api/v1/vendor/documents/${gst}/files/front`)
      .expect(404);
    await as(customer).get('/api/v1/vendor/documents').expect(404);
  });

  it('checks the file from its bytes, its size and the details', async () => {
    const url = '/api/v1/vendor/documents';
    const text = await upload(
      vendorToken,
      url,
      { type: 'pan' },
      Buffer.from('just some text, renamed to .pdf'),
    ).expect(415);
    expect(text.body.code).toBe('UNSUPPORTED_FILE_TYPE');
    const none = await upload(vendorToken, url, { type: 'pan' }, null).expect(
      400,
    );
    expect(none.body.code).toBe('FILE_REQUIRED');
    const big = await upload(
      vendorToken,
      url,
      { type: 'pan' },
      Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]),
    ).expect(413);
    expect(big.body.code).toBe('FILE_TOO_LARGE');
    const wrong = await upload(vendorToken, url, { type: 'rc' }).expect(400);
    expect(wrong.body.code).toBe('INVALID_DOCUMENT_TYPE');
    const vehicleUrl = `/api/v1/vendor/vehicles/${vehicleId}/documents`;
    const noExpiry = await upload(vendorToken, vehicleUrl, {
      type: 'insurance',
    }).expect(400);
    expect(noExpiry.body.code).toBe('EXPIRY_DATE_REQUIRED');
    const expired = await upload(vendorToken, vehicleUrl, {
      type: 'insurance',
      expiryDate: PAST,
    }).expect(400);
    expect(expired.body.code).toBe('DOCUMENT_EXPIRED');
    const badDate = await upload(vendorToken, vehicleUrl, {
      type: 'insurance',
      expiryDate: '31-12-2030',
    }).expect(400);
    expect(badDate.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: ['expiryDate must be a date (YYYY-MM-DD)'],
    });
    // Nothing was stored by the refused uploads.
    expect(storage.disk.keys()).toHaveLength(1);
  });

  let licence: string;
  it('verifies driver documents; a newer verified one replaces the old', async () => {
    const url = `/api/v1/vendor/drivers/${driverId}/documents`;
    const first = await upload(
      vendorToken,
      url,
      { type: 'driving_licence', expiryDate: FUTURE },
      JPEG,
      PNG,
    ).expect(201);
    licence = first.body.id;
    expect(first.body.files).toEqual([
      { side: 'front', contentType: 'image/jpeg', sizeBytes: JPEG.length },
      { side: 'back', contentType: 'image/png', sizeBytes: PNG.length },
    ]);
    await upload(otherVendor, url, { type: 'driving_licence' }).expect(404);

    // Staff see it waiting for review, but only those who may approve verify it.
    const queue = await as(ops).get('/api/v1/admin/documents').expect(200);
    expect(queue.body.map((d: any) => d.id)).toEqual(
      expect.arrayContaining([gst, licence]),
    );
    expect(queue.body.find((d: any) => d.id === licence).vendorName).toBe(
      'VND-DOCS01',
    );
    await as(vendorToken).get('/api/v1/admin/documents').expect(403);
    const admin = `/api/v1/admin/drivers/${driverId}/documents`;
    await as(ops).post(`${admin}/${licence}/verify`).expect(403);
    await as(ops).get(`${admin}/${licence}/files/back`).expect(200);
    const verified = await as(superAdmin)
      .post(`${admin}/${licence}/verify`)
      .expect(200);
    expect(verified.body).toMatchObject({
      status: 'verified',
      verifiedAt: expect.any(String),
    });
    const again = await as(superAdmin)
      .post(`${admin}/${licence}/verify`)
      .expect(409);
    expect(again.body.code).toBe('DOCUMENT_ALREADY_REVIEWED');
    const keep = await as(vendorToken).delete(`${url}/${licence}`).expect(409);
    expect(keep.body.code).toBe('DOCUMENT_VERIFIED');

    const renewed = await upload(
      vendorToken,
      url,
      { type: 'driving_licence', expiryDate: FUTURE },
      PDF,
    ).expect(201);
    await as(superAdmin).post(`${admin}/${renewed.body.id}/verify`).expect(200);
    const current = await as(vendorToken).get(url).expect(200);
    expect(current.body.map((d: any) => [d.id, d.status])).toEqual([
      [renewed.body.id, 'verified'],
    ]);
    const history = await as(vendorToken)
      .get(`${url}?history=true`)
      .expect(200);
    expect(history.body.map((d: any) => d.status)).toEqual([
      'verified',
      'replaced',
    ]);
  });

  it('rejects with a reason; the vendor can take back an unverified document', async () => {
    const url = `/api/v1/vendor/vehicles/${vehicleId}/documents`;
    const permit = await upload(vendorToken, url, {
      type: 'permit',
      expiryDate: FUTURE,
    }).expect(201);
    const rejected = await as(superAdmin)
      .post(
        `/api/v1/admin/vehicles/${vehicleId}/documents/${permit.body.id}/reject`,
        { reason: 'Blurred; upload a clear scan' },
      )
      .expect(200);
    expect(rejected.body).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Blurred; upload a clear scan',
    });
    const before = storage.disk.keys().length;
    await as(vendorToken).delete(`${url}/${permit.body.id}`).expect(204);
    expect(storage.disk.keys()).toHaveLength(before - 1);
    // Staff can upload for the vendor too, e.g. while onboarding it.
    await upload(superAdmin, `/api/v1/admin/vendors/${vendorId}/documents`, {
      type: 'pan',
    }).expect(201);
  });

  it('keeps profile and vehicle photos, replacing the old file', async () => {
    await as(customer).get('/api/v1/me/photo').expect(404);
    const set = await upload(
      customer,
      '/api/v1/me/photo',
      {},
      PNG,
      undefined,
      'put',
    ).expect(200);
    expect(set.body.url).toMatch(/^https:\/\/files\.test\/f\?/);
    const photos = () =>
      storage.disk.keys().filter((k) => k.startsWith('photos/users/'));
    expect(photos()).toHaveLength(1);
    await upload(
      customer,
      '/api/v1/me/photo',
      {},
      JPEG,
      undefined,
      'put',
    ).expect(200);
    expect(photos()).toHaveLength(1);
    expect(photos()[0]).toMatch(/\.jpg$/);
    const pdf = await upload(
      customer,
      '/api/v1/me/photo',
      {},
      PDF,
      undefined,
      'put',
    ).expect(415);
    expect(pdf.body.message).toBe('Photos must be JPEG, PNG or WebP');
    await as(customer).get('/api/v1/me/photo').expect(200);
    await as(customer).delete('/api/v1/me/photo').expect(204);
    expect(photos()).toHaveLength(0);

    // The vendor sets the driver's and the vehicle's photos; views link them.
    await upload(
      vendorToken,
      `/api/v1/vendor/drivers/${driverId}/photo`,
      {},
      JPEG,
      undefined,
      'put',
    ).expect(200);
    await upload(
      vendorToken,
      `/api/v1/vendor/vehicles/${vehicleId}/photo`,
      {},
      PNG,
      undefined,
      'put',
    ).expect(200);
    await upload(
      otherVendor,
      `/api/v1/vendor/vehicles/${vehicleId}/photo`,
      {},
      PNG,
      undefined,
      'put',
    ).expect(404);
    const driver = await as(vendorToken)
      .get(`/api/v1/vendor/drivers/${driverId}`)
      .expect(200);
    expect(driver.body.photoUrl).toMatch(/^https:\/\/files\.test\/f\?/);
    const vehicle = await as(superAdmin)
      .get(`/api/v1/admin/vehicles/${vehicleId}`)
      .expect(200);
    expect(vehicle.body.photoUrl).toMatch(/^https:\/\/files\.test\/f\?/);
  });

  it('lets browsers read Retry-After', async () => {
    const res = await http()
      .get('/api/v1/document-types')
      .set('Origin', 'https://www.gocabxi.com')
      .expect(401);
    expect(res.headers['access-control-expose-headers']).toBe('Retry-After');
  });
});
