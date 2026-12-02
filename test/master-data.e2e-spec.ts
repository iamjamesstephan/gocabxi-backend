import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { auditLogs, roles, userRoles, users } from '../src/database/schema.js';
import { createTestApp, fastHasher } from './test-app.js';

const PASSWORD = 'correct-horse-battery';

describe('Master data (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let admin: string;
  let finance: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  const staffToken = async (mobile: string, roleKey: string) => {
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
    ({ app, db, close } = await createTestApp());
    admin = await staffToken('+919000000201', 'admin');
    finance = await staffToken('+919000000202', 'finance');
  });

  afterAll(async () => {
    await close();
  });

  describe('service types', () => {
    it('are seeded and listed publicly in display order', async () => {
      const res = await http().get('/api/v1/service-types').expect(200);
      expect(res.body.map((s: any) => s.key)).toEqual([
        'one_way',
        'round_trip',
        'airport',
        'local_rental',
      ]);
    });

    it('can be edited and deactivated by Admin, hiding them publicly', async () => {
      const res = await as(admin)
        .patch('/api/v1/admin/service-types/local_rental', {
          name: 'Local Hourly Rental',
          isActive: false,
        })
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'Local Hourly Rental',
        isActive: false,
      });

      const pub = await http().get('/api/v1/service-types').expect(200);
      expect(pub.body.map((s: any) => s.key)).not.toContain('local_rental');
      const all = await as(admin)
        .get('/api/v1/admin/service-types')
        .expect(200);
      expect(all.body).toHaveLength(4);

      await as(admin)
        .patch('/api/v1/admin/service-types/local_rental', { isActive: true })
        .expect(200);
      await as(admin)
        .patch('/api/v1/admin/service-types/nope', { isActive: true })
        .expect(404);
    });
  });

  describe('vehicle categories', () => {
    let sedanId: string;

    it('are created by Admin and listed publicly', async () => {
      const res = await as(admin)
        .post('/api/v1/admin/vehicle-categories', {
          name: '  Sedan ',
          examples: 'Swift Dzire, Toyota Etios',
          seatingCapacity: 4,
          luggageCapacity: 2,
          fuelTypes: ['diesel', 'cng'],
          sortOrder: 1,
        })
        .expect(201);
      sedanId = res.body.id;
      expect(res.body).toMatchObject({
        name: 'Sedan',
        hasAc: true,
        isActive: true,
      });

      const pub = await http().get('/api/v1/vehicle-categories').expect(200);
      expect(pub.body).toEqual([
        expect.objectContaining({
          id: sedanId,
          name: 'Sedan',
          seatingCapacity: 4,
        }),
      ]);
    });

    it('rejects a duplicate name (any case) with 409', async () => {
      await as(admin)
        .post('/api/v1/admin/vehicle-categories', {
          name: 'SEDAN',
          seatingCapacity: 4,
        })
        .expect(409);
    });

    it('validates the body', async () => {
      await as(admin)
        .post('/api/v1/admin/vehicle-categories', {
          name: 'Bus',
          seatingCapacity: 0,
        })
        .expect(400);
      await as(admin)
        .post('/api/v1/admin/vehicle-categories', {
          name: 'Bus',
          seatingCapacity: 30,
          fuelTypes: ['coal'],
        })
        .expect(400);
      await as(admin)
        .patch('/api/v1/admin/vehicle-categories/not-a-uuid', {
          isActive: false,
        })
        .expect(400);
    });

    it('records changes in the audit log and hides inactive ones publicly', async () => {
      await as(admin)
        .patch(`/api/v1/admin/vehicle-categories/${sedanId}`, {
          seatingCapacity: 5,
          isActive: false,
        })
        .expect(200);
      const pub = await http().get('/api/v1/vehicle-categories').expect(200);
      expect(pub.body).toEqual([]);

      const [entry] = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityId, sedanId),
            eq(auditLogs.action, 'master_data.edit'),
          ),
        );
      expect(entry).toMatchObject({
        module: 'master_data',
        previousValue: { seatingCapacity: 4, isActive: true },
        newValue: { seatingCapacity: 5, isActive: false },
      });
    });
  });

  describe('cities', () => {
    let chennaiId: string;

    it('are created with the services they offer', async () => {
      const res = await as(admin)
        .post('/api/v1/admin/cities', {
          name: 'Chennai',
          state: 'Tamil Nadu',
          latitude: 13.0827,
          longitude: 80.2707,
          serviceTypes: ['airport', 'one_way'],
        })
        .expect(201);
      chennaiId = res.body.id;
      // Listed in service type display order.
      expect(res.body).toMatchObject({
        name: 'Chennai',
        countryCode: 'IN',
        serviceTypes: ['one_way', 'airport'],
      });
      await as(admin)
        .post('/api/v1/admin/cities', {
          name: 'Madurai',
          state: 'Tamil Nadu',
          serviceTypes: ['one_way'],
        })
        .expect(201);
    });

    it('rejects a duplicate city and unknown service types', async () => {
      await as(admin)
        .post('/api/v1/admin/cities', { name: 'chennai', state: 'TAMIL NADU' })
        .expect(409);
      await as(admin)
        .post('/api/v1/admin/cities', {
          name: 'Salem',
          state: 'Tamil Nadu',
          serviceTypes: ['helicopter'],
        })
        .expect(400);
      await as(admin)
        .post('/api/v1/admin/cities', { name: 'X', state: 'Y', latitude: 123 })
        .expect(400);
    });

    it('filters the public list by service type', async () => {
      const airport = await http()
        .get('/api/v1/cities?serviceType=airport')
        .expect(200);
      expect(airport.body.map((c: any) => c.name)).toEqual(['Chennai']);
      const all = await http().get('/api/v1/cities').expect(200);
      expect(all.body.map((c: any) => c.name)).toEqual(['Chennai', 'Madurai']);
    });

    it('replaces the service list on update and hides deactivated cities', async () => {
      const res = await as(admin)
        .patch(`/api/v1/admin/cities/${chennaiId}`, {
          serviceTypes: ['round_trip'],
        })
        .expect(200);
      expect(res.body.serviceTypes).toEqual(['round_trip']);

      await as(admin)
        .patch(`/api/v1/admin/cities/${chennaiId}`, { isActive: false })
        .expect(200);
      const pub = await http().get('/api/v1/cities').expect(200);
      expect(pub.body.map((c: any) => c.name)).toEqual(['Madurai']);
    });
  });

  describe('permissions', () => {
    it('lets view-only roles read but not change master data', async () => {
      await as(finance).get('/api/v1/admin/vehicle-categories').expect(200);
      await as(finance).get('/api/v1/admin/cities').expect(200);
      await as(finance)
        .post('/api/v1/admin/vehicle-categories', {
          name: 'SUV',
          seatingCapacity: 6,
        })
        .expect(403);
      await as(finance)
        .patch('/api/v1/admin/service-types/airport', { isActive: false })
        .expect(403);
    });

    it('needs a token for admin routes', async () => {
      await http().get('/api/v1/admin/cities').expect(401);
    });
  });
});
