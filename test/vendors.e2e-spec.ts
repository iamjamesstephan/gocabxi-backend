import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  cities,
  roles,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';

const COMPLETE = {
  legalName: 'Sri Travels Private Limited',
  businessType: 'private_limited',
  address: {
    line1: '12, Anna Salai',
    city: 'Chennai',
    state: 'Tamil Nadu',
    pincode: '600002',
  },
  pan: 'ABCDE1234F',
  gstin: '33ABCDE1234F1Z5',
  bank: {
    accountHolderName: 'Sri Travels',
    bankName: 'State Bank of India',
    accountNumber: '00001234567890',
    ifsc: 'SBIN0001234',
  },
  driverCapacity: 10,
  serviceTypes: ['one_way', 'airport'],
};

describe('Vendor onboarding (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let owner: string; // vendor owner token (OTP)
  let vendorId: string;
  let admin: string;
  let ops: string;
  let finance: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object) =>
      http().put(url).set('Authorization', `Bearer ${token}`).send(body),
  });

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

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms));
    [{ id: chennai }] = await db
      .insert(cities)
      .values({ name: 'Chennai', state: 'Tamil Nadu' })
      .returning({ id: cities.id });
    [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    admin = await staff('+919000000701', 'admin');
    ops = await staff('+919000000702', 'operations_executive');
    finance = await staff('+919000000703', 'finance');
  });

  afterAll(async () => {
    await close();
  });

  describe('self-registration', () => {
    it('lets a signed-in user register a vendor and become its Vendor Admin', async () => {
      owner = await otpSignIn('+919000000710', 'Murugan S');
      const res = await as(owner)
        .post('/api/v1/vendor/registration', { displayName: 'Sri Travels' })
        .expect(201);
      vendorId = res.body.id;
      expect(res.body).toMatchObject({
        code: expect.stringMatching(/^VND-[2-9A-HJ-NP-Z]{6}$/),
        status: 'draft',
        receivesBookings: false,
        displayName: 'Sri Travels',
        contactName: 'Murugan S',
        mobile: '+919000000710',
      });

      const me = await as(owner).get('/api/v1/auth/me').expect(200);
      expect(me.body.roles).toEqual([
        { key: 'customer', scope: 'customer', vendorId: null },
        { key: 'vendor_admin', scope: 'vendor', vendorId },
      ]);
      expect(me.body.permissions).toContain('dispatch.approve');
    });

    it('allows one vendor per user and none for staff', async () => {
      await as(owner)
        .post('/api/v1/vendor/registration', { displayName: 'Second' })
        .expect(409);
      await as(ops)
        .post('/api/v1/vendor/registration', { displayName: 'Staff vendor' })
        .expect(403);
    });

    it('lists what is missing when submitting too early', async () => {
      const res = await as(owner)
        .post('/api/v1/vendor/profile/submit')
        .expect(400);
      expect(res.body.message).toEqual(
        expect.arrayContaining([
          'legalName is required',
          'bank.ifsc is required',
          'At least one service city is required',
        ]),
      );
    });

    it('validates Indian business details', async () => {
      const res = await as(owner)
        .patch('/api/v1/vendor/profile', {
          pan: 'ABC123',
          bank: { accountHolderName: 'x', accountNumber: '12', ifsc: 'sbin1' },
        })
        .expect(400);
      expect(res.body.message).toEqual(
        expect.arrayContaining([
          'pan must be like ABCDE1234F',
          'bank.accountNumber must be 9-18 digits',
          'bank.ifsc must be like SBIN0001234',
        ]),
      );
    });

    it('submits a complete profile, then only contact details are editable', async () => {
      await as(owner)
        .patch('/api/v1/vendor/profile', {
          ...COMPLETE,
          cityIds: [chennai],
          vehicleCategoryIds: [sedan],
        })
        .expect(200);
      const res = await as(owner)
        .post('/api/v1/vendor/profile/submit')
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'submitted',
        cityIds: [chennai],
        serviceTypes: ['one_way', 'airport'],
        vehicleCategoryIds: [sedan],
        bank: { accountNumber: '00001234567890' }, // the vendor sees its own
      });

      const locked = await as(owner)
        .patch('/api/v1/vendor/profile', {
          bank: COMPLETE.bank,
          contactName: 'M S',
        })
        .expect(409);
      expect(locked.body.message).toMatch(/Contact GoCabxi to change: bank/);
      await as(owner)
        .patch('/api/v1/vendor/profile', { contactName: 'Murugan Selvam' })
        .expect(200);
    });
  });

  describe('review by staff', () => {
    it('masks bank details except for Finance', async () => {
      const opsView = await as(ops)
        .get(`/api/v1/admin/vendors/${vendorId}`)
        .expect(200);
      expect(opsView.body.bank.accountNumber).toBe('••••7890');
      const financeView = await as(finance)
        .get(`/api/v1/admin/vendors/${vendorId}`)
        .expect(200);
      expect(financeView.body.bank.accountNumber).toBe('00001234567890');
      const list = await as(ops)
        .get('/api/v1/admin/vendors?status=submitted')
        .expect(200);
      expect(list.body.map((v: any) => v.id)).toEqual([vendorId]);
    });

    it('rejects with a reason the vendor sees, then accepts the resubmission', async () => {
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/review`)
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/reject`)
        .expect(400);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/reject`, {
          reason: 'GSTIN does not match the PAN',
        })
        .expect(200);
      const seen = await as(owner).get('/api/v1/vendor/profile').expect(200);
      expect(seen.body).toMatchObject({
        status: 'rejected',
        statusReason: 'GSTIN does not match the PAN',
      });

      await as(owner)
        .patch('/api/v1/vendor/profile', { gstin: '33ABCDE1234F2Z4' })
        .expect(200);
      await as(owner).post('/api/v1/vendor/profile/submit').expect(200);
    });

    it('approves, needs commercial terms to activate, then activates', async () => {
      await as(ops)
        .post(`/api/v1/admin/vendors/${vendorId}/approve`)
        .expect(403);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/approve`)
        .expect(200);
      const noTerms = await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/activate`)
        .expect(409);
      expect(noTerms.body.message).toBe(
        'Set commercial terms before activating the vendor',
      );

      await as(admin)
        .put(`/api/v1/admin/vendors/${vendorId}/commercial-terms`, {
          model: 'commission',
          commissionPercent: 15,
        })
        .expect(200);
      const res = await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/activate`)
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'active',
        receivesBookings: true,
      });
      expect(res.body.history.map((h: any) => h.to)).toEqual([
        'draft',
        'submitted',
        'under_review',
        'rejected',
        'submitted',
        'approved',
        'active',
      ]);
    });

    it('versions commercial terms', async () => {
      const res = await as(admin)
        .put(`/api/v1/admin/vendors/${vendorId}/commercial-terms`, {
          model: 'commission',
          commissionPercent: 12.5,
          minimumPayout: 500,
        })
        .expect(200);
      expect(res.body).toHaveLength(2);
      expect(res.body[0]).toMatchObject({
        commissionPercent: 12.5,
        minimumPayout: 500,
        current: true,
        effectiveUntil: null,
      });
      expect(res.body[1]).toMatchObject({
        commissionPercent: 15,
        current: false,
      });
      await as(admin)
        .put(`/api/v1/admin/vendors/${vendorId}/commercial-terms`, {
          model: 'fixed_payout',
        })
        .expect(400);
    });

    it('suspends and reactivates with reasons, and deactivation is final', async () => {
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/suspend`)
        .expect(400);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/suspend`, {
          reason: 'Expired permits',
        })
        .expect(200);
      const suspended = await as(owner)
        .get('/api/v1/vendor/profile')
        .expect(200);
      expect(suspended.body).toMatchObject({
        status: 'suspended',
        receivesBookings: false,
        statusReason: 'Expired permits',
      });
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/activate`)
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/deactivate`, {
          reason: 'Contract ended',
        })
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/vendors/${vendorId}/activate`)
        .expect(409);
      await as(admin)
        .patch(`/api/v1/admin/vendors/${vendorId}`, { contactName: 'x' })
        .expect(409);

      const audits = await db
        .select({ action: auditLogs.action })
        .from(auditLogs)
        .where(eq(auditLogs.entityId, vendorId));
      expect(audits.map((a) => a.action)).toEqual(
        expect.arrayContaining([
          'vendors.create',
          'vendors.reject',
          'vendors.approve',
          'vendors.configure',
          'vendors.delete',
        ]),
      );
    });
  });

  describe('created by staff', () => {
    it("makes the owner's mobile the Vendor Admin, who signs in by OTP", async () => {
      const res = await as(admin)
        .post('/api/v1/admin/vendors', {
          displayName: 'Kovai Cabs',
          contactName: 'Lakshmi R',
          mobile: '+91 90000 00720',
          ...COMPLETE,
          cityIds: [chennai],
          vehicleCategoryIds: [sedan],
        })
        .expect(201);
      expect(res.body).toMatchObject({
        status: 'draft',
        mobile: '+919000000720',
      });

      const lakshmi = await otpSignIn('+919000000720');
      const profile = await as(lakshmi)
        .get('/api/v1/vendor/profile')
        .expect(200);
      expect(profile.body.id).toBe(res.body.id);
      await as(lakshmi).post('/api/v1/vendor/profile/submit').expect(200);
    });

    it('refuses a staff mobile or one that already has a vendor', async () => {
      const base = { displayName: 'X', contactName: 'Y' };
      await as(admin)
        .post('/api/v1/admin/vendors', { ...base, mobile: '+919000000702' })
        .expect(400);
      await as(admin)
        .post('/api/v1/admin/vendors', { ...base, mobile: '+919000000720' })
        .expect(409);
    });

    it('needs vendors.create; customers have no vendor portal', async () => {
      await as(finance)
        .post('/api/v1/admin/vendors', {
          displayName: 'X',
          contactName: 'Y',
          mobile: '+919000000730',
        })
        .expect(403);
      const customer = await otpSignIn('+919000000740', 'Asha');
      await as(customer).get('/api/v1/vendor/profile').expect(404);
      await as(customer).get('/api/v1/admin/vendors').expect(403);
    });
  });
});
