import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  cities,
  cityServiceTypes,
  pricingRules,
  roles,
  serviceTypes,
  supportTickets,
  userRoles,
  users,
  vehicleCategories,
  vendors,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { SupportService } from '../src/support/support.service.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const HOUR = 3_600_000;

describe('Customer support (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let customer: string;
  let other: string;
  let agent: string;
  let agentId: string;
  let ops: string;
  let vendorUser: string;
  let customerId: string;
  let reference: string;
  let chennai: string;
  let sedan: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object = {}) =>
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
  const staff = async (mobile: string, roleKey: string, fullName: string) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName,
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
    return { token: res.body.accessToken as string, id: user.id };
  };
  const raise = (token: string, body: object) =>
    as(token).post('/api/v1/support/tickets', body);

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [
        DistanceService,
        { drivingKm: async () => ({ km: 140, source: 'google' }) },
      ],
    ]));
    const [{ id: oneWay }] = await db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, 'one_way'));
    [{ id: chennai }] = await db
      .insert(cities)
      .values({ name: 'Chennai', state: 'Tamil Nadu' })
      .returning({ id: cities.id });
    await db
      .insert(cityServiceTypes)
      .values({ cityId: chennai, serviceTypeId: oneWay });
    [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    await db
      .insert(pricingRules)
      .values({
        name: 'Sedan',
        serviceTypeId: oneWay,
        vehicleCategoryId: sedan,
        method: 'per_km',
        perKmPaise: 1_200,
      });

    ({ token: agent, id: agentId } = await staff(
      '+919000003001',
      'customer_support',
      'Priya (Support)',
    ));
    ({ token: ops } = await staff(
      '+919000003002',
      'operations_executive',
      'Arun (Ops)',
    ));
    customer = await otpSignIn('+919000003010', 'Ravi Kumar');
    other = await otpSignIn('+919000003011', 'Meena');
    [{ id: customerId }] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.mobile, '+919000003010'));

    const quote = await http()
      .post('/api/v1/quotes')
      .send({
        serviceType: 'one_way',
        pickup: {
          address: 'T Nagar',
          latitude: 13.04,
          longitude: 80.23,
          cityId: chennai,
        },
        drop: { address: 'Vellore', latitude: 12.92, longitude: 79.13 },
        pickupAt: new Date(Date.now() + 48 * HOUR).toISOString(),
      })
      .expect(201);
    const booking = await as(customer)
      .post('/api/v1/bookings', {
        quoteId: quote.body.id,
        vehicleCategoryId: sedan,
      })
      .expect(201);
    reference = booking.body.reference;

    const ownerMobile = '+919000003020';
    const [owner] = await db
      .insert(users)
      .values({ fullName: 'Owner', mobile: ownerMobile })
      .returning({ id: users.id });
    const [vendor] = await db
      .insert(vendors)
      .values({
        code: 'VND-SUP001',
        displayName: 'Sri Travels',
        contactName: 'Owner',
        mobile: ownerMobile,
        status: 'active',
        approvedAt: new Date(),
      })
      .returning({ id: vendors.id });
    const [vendorAdmin] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'vendor_admin'), isNull(roles.vendorId)));
    await db
      .insert(userRoles)
      .values({
        userId: owner.id,
        roleId: vendorAdmin.id,
        vendorId: vendor.id,
      });
    vendorUser = await otpSignIn(ownerMobile);
  });

  afterAll(async () => {
    await close();
  });

  it('lists the default categories', async () => {
    const res = await as(customer)
      .get('/api/v1/support/categories')
      .expect(200);
    expect(res.body.map((c: any) => c.key)).toEqual([
      'payment',
      'driver',
      'vendor',
      'cancellation',
      'route',
      'lost_item',
      'complaint',
      'other',
    ]);
  });

  describe('a customer ticket from raising to closing', () => {
    let number: string;

    it('is raised about one of their bookings', async () => {
      const res = await raise(customer, {
        category: 'payment',
        subject: 'Charged twice',
        description: 'Two debits of Rs.1764',
        bookingReference: reference.toLowerCase(),
      }).expect(201);
      number = res.body.number;
      expect(res.body).toMatchObject({
        number: expect.stringMatching(/^TKT-[A-Z0-9]{6}$/),
        status: 'open',
        category: { key: 'payment', name: 'Payment' },
        bookingReference: reference,
        messages: [{ from: 'you', body: 'Two debits of Rs.1764' }],
      });
      expect(res.body.priority).toBeUndefined(); // internal to staff
    });

    it("is private: not someone else's booking or ticket", async () => {
      const res = await raise(other, {
        category: 'payment',
        subject: 'x',
        description: 'y',
        bookingReference: reference,
      }).expect(404);
      expect(res.body.code).toBe('BOOKING_NOT_FOUND');
      await as(other).get(`/api/v1/support/tickets/${number}`).expect(404);
      expect(
        (await as(other).get('/api/v1/support/tickets').expect(200)).body,
      ).toEqual([]);
      await as(customer).get('/api/v1/admin/support/tickets').expect(403);
    });

    it('reaches the support desk with SLA deadlines (medium: 8 h response, 48 h resolution)', async () => {
      const list = await as(agent)
        .get('/api/v1/admin/support/tickets?status=open&assignee=unassigned')
        .expect(200);
      const t = list.body.find((x: any) => x.number === number);
      expect(t).toMatchObject({
        priority: 'medium',
        raisedVia: 'customer',
        raisedBy: { name: 'Ravi Kumar', mobile: '+919000003010' },
        team: 'support',
        assignedTo: null,
        sla: {
          firstRespondedAt: null,
          responseBreached: false,
          resolutionBreached: false,
        },
      });
      const raisedAt = new Date(t.createdAt).getTime();
      expect(new Date(t.sla.firstResponseDueAt).getTime() - raisedAt).toBe(
        8 * HOUR,
      );
      expect(new Date(t.sla.resolutionDueAt).getTime() - raisedAt).toBe(
        48 * HOUR,
      );
      const byBooking = await as(ops)
        .get(`/api/v1/admin/support/tickets?bookingReference=${reference}`)
        .expect(200);
      expect(byBooking.body).toHaveLength(1);
      const summary = await as(agent)
        .get('/api/v1/admin/support/summary')
        .expect(200);
      expect(summary.body).toMatchObject({
        byStatus: { open: 1 },
        unassigned: 1,
        breached: 0,
      });
    });

    it('is assigned to a support person', async () => {
      await as(ops)
        .post(`/api/v1/admin/support/tickets/${number}/assign`, {
          userId: 'me',
        })
        .expect(403);
      const wrong = await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/assign`, {
          userId: customerId,
        })
        .expect(400);
      expect(wrong.body.code).toBe('ASSIGNEE_NOT_SUPPORT_STAFF');
      const res = await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/assign`, {
          userId: 'me',
          team: 'finance',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        assignedTo: { id: agentId, name: 'Priya (Support)' },
        team: 'finance',
      });
    });

    it('keeps internal notes from the customer; a reply is the first response', async () => {
      await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/messages`, {
          body: 'Checked Razorpay: two captures',
          internal: true,
        })
        .expect(200);
      const reply = await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/messages`, {
          body: 'We are checking with the bank.',
        })
        .expect(200);
      expect(reply.body.status).toBe('in_progress');
      expect(reply.body.sla.firstRespondedAt).not.toBeNull();
      expect(
        reply.body.messages.some(
          (m: any) => m.internal && m.body === 'Checked Razorpay: two captures',
        ),
      ).toBe(true);

      const seen = await as(customer)
        .get(`/api/v1/support/tickets/${number}`)
        .expect(200);
      const bodies = seen.body.messages.map((m: any) => m.body);
      expect(bodies).toContain('We are checking with the bank.');
      expect(bodies).not.toContain('Checked Razorpay: two captures');
      expect(bodies.some((b: string) => b.startsWith('Assigned to'))).toBe(
        false,
      );
      expect(seen.body.messages.at(-1)).toMatchObject({ from: 'support' });
    });

    it('goes back to support when the customer answers', async () => {
      await as(agent)
        .patch(`/api/v1/admin/support/tickets/${number}`, {
          status: 'waiting_on_customer',
        })
        .expect(200);
      const res = await as(customer)
        .post(`/api/v1/support/tickets/${number}/messages`, {
          body: 'Statement attached by email',
        })
        .expect(200);
      expect(res.body.status).toBe('in_progress');
    });

    it('is resolved, confirmed by the customer, and then closed for good', async () => {
      const notYet = await as(customer)
        .post(`/api/v1/support/tickets/${number}/close`)
        .expect(409);
      expect(notYet.body.code).toBe('TICKET_NOT_RESOLVED');
      await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/resolve`, {
          resolution: 'Duplicate charge refunded',
        })
        .expect(200);
      const seen = await as(customer)
        .get(`/api/v1/support/tickets/${number}`)
        .expect(200);
      expect(seen.body).toMatchObject({
        status: 'resolved',
        resolution: 'Duplicate charge refunded',
      });
      const closed = await as(customer)
        .post(`/api/v1/support/tickets/${number}/close`)
        .expect(200);
      expect(closed.body.status).toBe('closed');
      const late = await as(customer)
        .post(`/api/v1/support/tickets/${number}/messages`, {
          body: 'one more thing',
        })
        .expect(409);
      expect(late.body.code).toBe('TICKET_CLOSED');
      const staffView = await as(agent)
        .get(`/api/v1/admin/support/tickets/${number}`)
        .expect(200);
      expect(staffView.body).toMatchObject({
        closureReason: 'resolved',
        sla: { resolutionBreached: false },
      });
    });
  });

  describe('staff tickets, priority and closing', () => {
    let number: string;

    it('raises a ticket for a customer by mobile, with a priority', async () => {
      const res = await as(ops)
        .post('/api/v1/admin/support/tickets', {
          customerMobile: '+919000003010',
          category: 'lost_item',
          subject: 'Left a bag in the cab',
          description: 'Called the helpline at 9 PM',
          priority: 'high',
        })
        .expect(201);
      number = res.body.number;
      expect(res.body).toMatchObject({
        raisedVia: 'staff',
        priority: 'high',
        raisedBy: { name: 'Ravi Kumar' },
      });
      const raisedAt = new Date(res.body.createdAt).getTime();
      expect(
        new Date(res.body.sla.firstResponseDueAt).getTime() - raisedAt,
      ).toBe(2 * HOUR);
      // The call note is internal; the customer still sees the ticket.
      const mine = await as(customer)
        .get(`/api/v1/support/tickets/${number}`)
        .expect(200);
      expect(mine.body.messages).toEqual([]);
    });

    it('recomputes the deadlines when the priority changes', async () => {
      const res = await as(agent)
        .patch(`/api/v1/admin/support/tickets/${number}`, {
          priority: 'critical',
        })
        .expect(200);
      const raisedAt = new Date(res.body.createdAt).getTime();
      expect(new Date(res.body.sla.resolutionDueAt).getTime() - raisedAt).toBe(
        4 * HOUR,
      );
    });

    it('closes as a duplicate with a reason, and can be reopened', async () => {
      await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/close`, {
          reason: 'resolved',
        })
        .expect(400);
      const closed = await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/close`, {
          reason: 'duplicate',
          note: 'Same as phone call ticket',
        })
        .expect(200);
      expect(closed.body).toMatchObject({
        status: 'closed',
        closureReason: 'duplicate',
      });
      await as(agent)
        .patch(`/api/v1/admin/support/tickets/${number}`, { priority: 'low' })
        .expect(409);
      const reopened = await as(agent)
        .post(`/api/v1/admin/support/tickets/${number}/reopen`, {
          reason: 'Customer called again',
        })
        .expect(200);
      expect(reopened.body).toMatchObject({
        status: 'in_progress',
        closureReason: null,
      });
    });

    it('needs a booking or a mobile', async () => {
      const res = await as(ops)
        .post('/api/v1/admin/support/tickets', {
          category: 'other',
          subject: 'x',
          description: 'y',
        })
        .expect(400);
      expect(res.body.code).toBe('TICKET_CUSTOMER_REQUIRED');
    });
  });

  describe('escalation', () => {
    it('escalates by hand, raising the priority', async () => {
      const t = await raise(customer, {
        category: 'complaint',
        subject: 'Rude driver',
        description: 'Details',
      }).expect(201);
      const res = await as(agent)
        .post(`/api/v1/admin/support/tickets/${t.body.number}/escalate`, {
          reason: 'VIP customer',
        })
        .expect(200);
      expect(res.body).toMatchObject({ escalationLevel: 1, priority: 'high' });
    });

    it('escalates overdue tickets automatically: no response, then no resolution', async () => {
      const t = await raise(customer, {
        category: 'route',
        subject: 'Wrong route',
        description: 'Took a longer road',
      }).expect(201);
      const number = t.body.number as string;
      const support = app.get(SupportService);
      await db
        .update(supportTickets)
        .set({ firstResponseDueAt: new Date(Date.now() - 60_000) })
        .where(eq(supportTickets.number, number));
      expect(await support.escalateOverdue()).toBe(1);
      let view = await as(agent)
        .get(`/api/v1/admin/support/tickets/${number}`)
        .expect(200);
      expect(view.body).toMatchObject({
        escalationLevel: 1,
        priority: 'high',
        sla: { responseBreached: true },
      });
      expect(await support.escalateOverdue()).toBe(0); // once per step

      await db
        .update(supportTickets)
        .set({ resolutionDueAt: new Date(Date.now() - 60_000) })
        .where(eq(supportTickets.number, number));
      expect(await support.escalateOverdue()).toBe(1);
      view = await as(agent)
        .get(`/api/v1/admin/support/tickets/${number}`)
        .expect(200);
      expect(view.body).toMatchObject({
        escalationLevel: 2,
        priority: 'critical',
        sla: { resolutionBreached: true },
      });
      expect(view.body.messages.at(-1)).toMatchObject({
        authorType: 'system',
        internal: true,
        body: 'Escalated: resolution deadline passed',
      });

      const breached = await as(agent)
        .get('/api/v1/admin/support/tickets?breached=true')
        .expect(200);
      expect(breached.body.map((x: any) => x.number)).toContain(number);
      const escalated = await as(agent)
        .get('/api/v1/admin/support/tickets?escalated=true')
        .expect(200);
      expect(escalated.body.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('vendors', () => {
    it('raise tickets from the vendor portal and see their own', async () => {
      const res = await raise(vendorUser, {
        category: 'payment',
        subject: 'Settlement query',
        description: 'December payout',
      }).expect(201);
      const list = await as(vendorUser)
        .get('/api/v1/support/tickets')
        .expect(200);
      expect(list.body.map((x: any) => x.number)).toEqual([res.body.number]);
      const staffView = await as(agent)
        .get(`/api/v1/admin/support/tickets/${res.body.number}`)
        .expect(200);
      expect(staffView.body).toMatchObject({
        raisedVia: 'vendor',
        vendor: { code: 'VND-SUP001' },
      });
    });

    it("cannot link a booking that wasn't offered to them", async () => {
      await raise(vendorUser, {
        category: 'vendor',
        subject: 'x',
        description: 'y',
        bookingReference: reference,
      }).expect(404);
    });
  });

  describe('configuration', () => {
    it('adds and switches off categories', async () => {
      await as(ops)
        .post('/api/v1/admin/support/categories', {
          key: 'driver_behaviour',
          name: 'Driver behaviour',
        })
        .expect(201);
      const dup = await as(ops)
        .post('/api/v1/admin/support/categories', {
          key: 'driver_behaviour',
          name: 'Again',
        })
        .expect(409);
      expect(dup.body.code).toBe('TICKET_CATEGORY_EXISTS');
      await as(ops)
        .patch('/api/v1/admin/support/categories/driver_behaviour', {
          isActive: false,
        })
        .expect(200);
      const visible = await as(customer)
        .get('/api/v1/support/categories')
        .expect(200);
      expect(visible.body.map((c: any) => c.key)).not.toContain(
        'driver_behaviour',
      );
      const res = await raise(customer, {
        category: 'driver_behaviour',
        subject: 'x',
        description: 'y',
      }).expect(400);
      expect(res.body.code).toBe('TICKET_CATEGORY_UNKNOWN');
    });

    it('changes SLA targets for new tickets', async () => {
      await as(agent)
        .put('/api/v1/admin/support/sla/low', {
          responseMinutes: 60,
          resolutionMinutes: 30,
        })
        .expect(400);
      const res = await as(agent)
        .put('/api/v1/admin/support/sla/medium', {
          responseMinutes: 240,
          resolutionMinutes: 1440,
        })
        .expect(200);
      expect(res.body.find((r: any) => r.priority === 'medium')).toEqual({
        priority: 'medium',
        responseMinutes: 240,
        resolutionMinutes: 1440,
      });
      const t = await raise(customer, {
        category: 'other',
        subject: 'Question',
        description: 'Hello',
      }).expect(201);
      const view = await as(agent)
        .get(`/api/v1/admin/support/tickets/${t.body.number}`)
        .expect(200);
      expect(
        new Date(view.body.sla.firstResponseDueAt).getTime() -
          new Date(view.body.createdAt).getTime(),
      ).toBe(4 * HOUR);
    });
  });
});
