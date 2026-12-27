import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  roles,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { istDate } from '../src/quotes/trip-days.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const inDays = (days: number) =>
  istDate(new Date(Date.now() + days * 86_400_000));
const FUTURE = inDays(700);

describe('Drivers and vehicles (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let sedan: string;
  let suv: string;
  let admin: string;
  let ops: string;
  let vendorA: string; // Vendor Admin of vendor A
  let vendorB: string; // Vendor Admin of vendor B
  let vendorAId: string;
  let driverId: string;
  let vehicleId: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) =>
      http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  const otpSignIn = async (mobile: string) => {
    await http().post('/api/v1/auth/otp/request').send({ mobile }).expect(200);
    const res = await http()
      .post('/api/v1/auth/otp/verify')
      .send({ mobile, code: sms.lastCodeFor(mobile) })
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
  const newVendor = async (name: string, ownerMobile: string) => {
    const res = await as(admin)
      .post('/api/v1/admin/vendors', {
        displayName: name,
        contactName: `${name} owner`,
        mobile: ownerMobile,
        vehicleCategoryIds: [sedan],
      })
      .expect(201);
    return { id: res.body.id as string, token: await otpSignIn(ownerMobile) };
  };
  const driverBody = (overrides: object = {}) => ({
    fullName: 'Senthil Kumar',
    mobile: '+919000000811',
    licenseNumber: 'TN01 20110012345',
    licenseCategory: 'LMV-TR',
    licenseExpiry: FUTURE,
    govIdType: 'aadhaar',
    govIdNumber: '1234 5678 9012',
    ...overrides,
  });
  const vehicleBody = (overrides: object = {}) => ({
    registrationNumber: 'tn 01 ab 1234',
    make: 'Maruti Suzuki',
    model: 'Dzire',
    vehicleCategoryId: sedan,
    fuelType: 'diesel',
    seatingCapacity: 4,
    insuranceExpiry: FUTURE,
    permitExpiry: FUTURE,
    fitnessExpiry: FUTURE,
    ...overrides,
  });

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms));
    [{ id: sedan }, { id: suv }] = await db
      .insert(vehicleCategories)
      .values([
        { name: 'Sedan', seatingCapacity: 4 },
        { name: 'SUV', seatingCapacity: 7 },
      ])
      .returning({ id: vehicleCategories.id });
    admin = await staff('+919000000801', 'admin');
    ops = await staff('+919000000802', 'operations_executive');
    ({ id: vendorAId, token: vendorA } = await newVendor(
      'Sri Travels',
      '+919000000810',
    ));
    ({ token: vendorB } = await newVendor('Kovai Cabs', '+919000000820'));
  });

  afterAll(async () => {
    await close();
  });

  describe('drivers', () => {
    it('adds a pending driver who can sign in to the driver app', async () => {
      const res = await as(vendorA)
        .post('/api/v1/vendor/drivers', driverBody())
        .expect(201);
      driverId = res.body.id;
      expect(res.body).toMatchObject({
        status: 'pending',
        availability: 'offline',
        assignable: false,
        licenseNumber: 'TN0120110012345',
        govIdNumber: '123456789012', // the Vendor Admin sees it in full
        compliance: { ok: true, expired: [] },
      });

      const driver = await otpSignIn('+919000000811');
      const profile = await as(driver)
        .get('/api/v1/driver/profile')
        .expect(200);
      expect(profile.body).toMatchObject({
        id: driverId,
        vendor: { displayName: 'Sri Travels' },
      });
      const me = await as(driver).get('/api/v1/auth/me').expect(200);
      expect(me.body.roles.map((r: any) => r.key)).toContain('driver');
    });

    it('refuses duplicates, staff mobiles and bad details', async () => {
      await as(vendorA)
        .post('/api/v1/vendor/drivers', driverBody({ mobile: '+919000000812' }))
        .expect(409); // same licence
      await as(vendorB)
        .post(
          '/api/v1/vendor/drivers',
          driverBody({ licenseNumber: 'KA0520190000001' }),
        )
        .expect(409); // already a driver (BR-005: no cross-vendor drivers)
      await as(vendorA)
        .post(
          '/api/v1/vendor/drivers',
          driverBody({
            mobile: '+919000000802',
            licenseNumber: 'TN0920150000002',
          }),
        )
        .expect(400);
      const bad = await as(vendorA)
        .post(
          '/api/v1/vendor/drivers',
          driverBody({ licenseCategory: 'XYZ', licenseExpiry: '31-12-2030' }),
        )
        .expect(400);
      expect(bad.body.message).toContain(
        'licenseExpiry must be a date like 2027-03-31',
      );
    });

    it('approves only with a valid licence', async () => {
      const second = await as(vendorA)
        .post(
          '/api/v1/vendor/drivers',
          driverBody({
            fullName: 'Ravi',
            mobile: '+919000000813',
            licenseNumber: 'TN0720180000003',
            licenseExpiry: inDays(-1),
          }),
        )
        .expect(201);
      const expired = await as(admin)
        .post(`/api/v1/admin/drivers/${second.body.id}/approve`)
        .expect(409);
      expect(expired.body.message).toBe(
        'Expired: license. Update it before approving.',
      );
      await as(vendorA)
        .patch(`/api/v1/vendor/drivers/${second.body.id}`, {
          licenseExpiry: FUTURE,
        })
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/drivers/${second.body.id}/approve`)
        .expect(200);

      const res = await as(admin)
        .post(`/api/v1/admin/drivers/${driverId}/approve`)
        .expect(200);
      expect(res.body).toMatchObject({ status: 'active', assignable: true });
      expect(res.body.history.map((h: any) => h.to)).toEqual([
        'pending',
        'active',
      ]);
    });

    it('masks government IDs for staff who do not verify drivers', async () => {
      const opsView = await as(ops)
        .get(`/api/v1/admin/drivers/${driverId}`)
        .expect(200);
      expect(opsView.body.govIdNumber).toBe('••••9012');
      const adminView = await as(admin)
        .get(`/api/v1/admin/drivers/${driverId}`)
        .expect(200);
      expect(adminView.body.govIdNumber).toBe('123456789012');
    });

    it('keeps vendors to their own drivers', async () => {
      await as(vendorB).get(`/api/v1/vendor/drivers/${driverId}`).expect(404);
      await as(vendorB)
        .patch(`/api/v1/vendor/drivers/${driverId}`, { address: 'x' })
        .expect(404);
      const list = await as(vendorB).get('/api/v1/vendor/drivers').expect(200);
      expect(list.body).toEqual([]);
    });
  });

  describe('vehicles and mapping', () => {
    it("adds a vehicle in one of the vendor's categories", async () => {
      await as(vendorA)
        .post(
          '/api/v1/vendor/vehicles',
          vehicleBody({ vehicleCategoryId: suv }),
        )
        .expect(400);
      const badReg = await as(vendorA)
        .post(
          '/api/v1/vendor/vehicles',
          vehicleBody({ registrationNumber: 'ABC' }),
        )
        .expect(400);
      expect(badReg.body.message).toMatch(/registrationNumber must be like/);

      const res = await as(vendorA)
        .post('/api/v1/vendor/vehicles', vehicleBody())
        .expect(201);
      vehicleId = res.body.id;
      expect(res.body).toMatchObject({
        registrationNumber: 'TN01AB1234',
        status: 'pending',
        assignable: false,
      });
      await as(vendorA)
        .post(
          '/api/v1/vendor/vehicles',
          vehicleBody({ registrationNumber: 'TN-01-AB-1234' }),
        )
        .expect(409);
    });

    it('maps only approved drivers and vehicles', async () => {
      await as(vendorA)
        .post(`/api/v1/vendor/drivers/${driverId}/vehicles`, { vehicleId })
        .expect(409);
      await as(admin)
        .post(`/api/v1/admin/vehicles/${vehicleId}/approve`)
        .expect(200);
      const res = await as(vendorA)
        .post(`/api/v1/vendor/drivers/${driverId}/vehicles`, { vehicleId })
        .expect(200);
      expect(res.body.vehicles).toEqual([
        expect.objectContaining({
          vehicleId,
          registrationNumber: 'TN01AB1234',
        }),
      ]);
      const vehicle = await as(vendorA)
        .get(`/api/v1/vendor/vehicles/${vehicleId}`)
        .expect(200);
      expect(vehicle.body.drivers).toEqual([
        expect.objectContaining({ driverId, fullName: 'Senthil Kumar' }),
      ]);
    });

    it('keeps a vehicle approved when documents are renewed, not when identity changes', async () => {
      const renewed = await as(vendorA)
        .patch(`/api/v1/vendor/vehicles/${vehicleId}`, {
          insuranceExpiry: inDays(900),
        })
        .expect(200);
      expect(renewed.body.status).toBe('active');

      const maintenance = await as(vendorA)
        .patch(`/api/v1/vendor/vehicles/${vehicleId}`, { inMaintenance: true })
        .expect(200);
      expect(maintenance.body).toMatchObject({
        status: 'active',
        assignable: false,
      });
      await as(vendorA)
        .patch(`/api/v1/vendor/vehicles/${vehicleId}`, { inMaintenance: false })
        .expect(200);

      const changed = await as(vendorA)
        .patch(`/api/v1/vendor/drivers/${driverId}`, {
          licenseNumber: 'TN0120110099999',
        })
        .expect(200);
      expect(changed.body).toMatchObject({ status: 'pending', vehicles: [] });
      await as(admin)
        .post(`/api/v1/admin/drivers/${driverId}/approve`)
        .expect(200);
    });

    it('lists documents expiring soon for staff', async () => {
      await as(vendorA)
        .post(
          '/api/v1/vendor/vehicles',
          vehicleBody({
            registrationNumber: 'TN02CD5678',
            permitExpiry: inDays(10),
          }),
        )
        .expect(201);
      const res = await as(ops)
        .get(
          `/api/v1/admin/vehicles?expiringWithinDays=30&vendorId=${vendorAId}`,
        )
        .expect(200);
      expect(res.body).toEqual([
        expect.objectContaining({
          registrationNumber: 'TN02CD5678',
          compliance: { ok: true, expired: [], expiringSoon: ['permit'] },
        }),
      ]);
    });

    it('suspends with a reason, ending mappings', async () => {
      await as(vendorA)
        .post(`/api/v1/vendor/drivers/${driverId}/vehicles`, { vehicleId })
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/drivers/${driverId}/suspend`)
        .expect(400);
      const res = await as(admin)
        .post(`/api/v1/admin/drivers/${driverId}/suspend`, {
          reason: 'Customer complaint',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'suspended',
        statusReason: 'Customer complaint',
        availability: 'offline',
        vehicles: [],
      });
      await as(admin)
        .post(`/api/v1/admin/drivers/${driverId}/reactivate`)
        .expect(200);
    });

    it('lets the vendor deactivate its vehicle', async () => {
      await as(vendorA)
        .post(`/api/v1/vendor/vehicles/${vehicleId}/deactivate`, {
          reason: 'Sold',
        })
        .expect(200);
      await as(vendorA)
        .patch(`/api/v1/vendor/vehicles/${vehicleId}`, { color: 'Red' })
        .expect(409);
    });

    it('checks permissions', async () => {
      const customer = await otpSignIn('+919000000890');
      await as(customer).get('/api/v1/vendor/drivers').expect(403);
      await as(customer).get('/api/v1/driver/profile').expect(404);
      await as(ops)
        .post(`/api/v1/admin/vehicles/${vehicleId}/approve`)
        .expect(403);
      await as(admin).get('/api/v1/vendor/drivers').expect(404); // staff have no vendor
    });
  });
});
