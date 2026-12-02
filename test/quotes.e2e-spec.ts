import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  cities,
  cityServiceTypes,
  pricingRules,
  quotes,
  serviceTypes,
  vehicleCategories,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { createTestApp, FakeSms } from './test-app.js';

/** One way is always 300 km in these tests. */
const fakeDistance = {
  drivingKm: vi.fn(async () => ({ km: 300, source: 'google' as const })),
};

const inDays = (days: number, hourIst = 9) => {
  const d = new Date(Date.now() + days * 86_400_000);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(d);
  return `${date}T${String(hourIst).padStart(2, '0')}:00:00+05:30`;
};

const CHENNAI_AIRPORT = {
  address: 'Chennai International Airport',
  latitude: 12.9941,
  longitude: 80.1709,
};
const BENGALURU_CENTRE = {
  address: 'MG Road, Bengaluru',
  latitude: 12.9757,
  longitude: 77.6061,
};

describe('Quotes (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let chennai: string;
  let bengaluru: string;
  let sedan: string;
  let suv: string;
  const http = () => request(app.getHttpServer());
  const quote = (body: object) =>
    http()
      .post('/api/v1/quotes')
      .send({
        serviceType: 'one_way',
        pickup: { ...CHENNAI_AIRPORT, cityId: chennai },
        drop: BENGALURU_CENTRE,
        pickupAt: inDays(3),
        ...body,
      });

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(new FakeSms(), [
      [DistanceService, fakeDistance],
    ]));
    const types = Object.fromEntries(
      (await db.select().from(serviceTypes)).map((s) => [s.key, s.id]),
    );
    [{ id: chennai }, { id: bengaluru }] = await db
      .insert(cities)
      .values([
        { name: 'Chennai', state: 'Tamil Nadu' },
        { name: 'Bengaluru', state: 'Karnataka' },
      ])
      .returning({ id: cities.id });
    await db.insert(cityServiceTypes).values(
      ['one_way', 'round_trip', 'local_rental'].map((k) => ({
        cityId: chennai,
        serviceTypeId: types[k],
      })),
    );
    [{ id: sedan }, { id: suv }] = await db
      .insert(vehicleCategories)
      .values([
        { name: 'Sedan', seatingCapacity: 4, sortOrder: 1 },
        { name: 'SUV', seatingCapacity: 7, sortOrder: 2 },
        { name: 'Traveller', seatingCapacity: 12, sortOrder: 3 }, // no rule: not offered
      ])
      .returning({ id: vehicleCategories.id });
    await db.insert(pricingRules).values([
      // ₹12/km + ₹150/day allowance, 250 km/day minimum.
      {
        name: 'Sedan one way',
        serviceTypeId: types.one_way,
        vehicleCategoryId: sedan,
        method: 'per_km',
        perKmPaise: 1_200,
        driverAllowanceMode: 'charged',
        driverAllowancePaise: 15_000,
      },
      {
        name: 'SUV one way',
        serviceTypeId: types.one_way,
        vehicleCategoryId: suv,
        method: 'per_km',
        perKmPaise: 1_600,
      },
      {
        name: 'Sedan round trip',
        serviceTypeId: types.round_trip,
        vehicleCategoryId: sedan,
        method: 'per_km',
        perKmPaise: 1_100,
        minKmPerDay: 250,
        driverAllowanceMode: 'charged',
        driverAllowancePaise: 30_000,
      },
      {
        name: 'Sedan 8h/80km',
        serviceTypeId: types.local_rental,
        vehicleCategoryId: sedan,
        method: 'package',
        baseFarePaise: 220_000,
        packageHours: 8,
        includedKm: 80,
        extraHourPaise: 20_000,
      },
    ]);
  });

  afterAll(async () => {
    await close();
  });

  it('prices every vehicle that has a rule, cheapest first', async () => {
    const res = await quote({}).expect(201);
    expect(res.body).toMatchObject({
      serviceType: 'one_way',
      distanceKm: 300,
      distanceSource: 'google',
      isExpired: false,
      optionCount: 2,
    });
    // Sedan: 300 × 12 + 150 = 3750 + 5% = 3937.5; SUV: 300 × 16 = 4800 + 5% = 5040.
    expect(
      res.body.options.map((o: any) => [o.vehicleCategory.name, o.fare.total]),
    ).toEqual([
      ['Sedan', 3937.5],
      ['SUV', 5040],
    ]);
    expect(res.body.options[0].fare.details.driverAllowance).toEqual({
      mode: 'charged',
      perDay: 150,
    });

    // Saved, and readable again by id.
    const again = await http().get(`/api/v1/quotes/${res.body.id}`).expect(200);
    expect(again.body.options).toEqual(res.body.options);
    const [row] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.id, res.body.id));
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(15 * 60_000);
  });

  it('leaves out vehicles too small for the passengers', async () => {
    const res = await quote({ passengers: 6 }).expect(201);
    expect(res.body.options.map((o: any) => o.vehicleCategory.name)).toEqual([
      'SUV',
    ]);
  });

  it('prices a round trip both ways with per-day minimum km and allowance', async () => {
    const res = await quote({
      serviceType: 'round_trip',
      pickupAt: inDays(3, 7),
      returnAt: inDays(5, 20),
    }).expect(201);
    expect(res.body).toMatchObject({ days: 3, distanceKm: 600 });
    // max(600, 250 × 3) = 750 km × 11 = 8250 + 3 × 300 = 9150, + 5% = 9607.5
    expect(res.body.options[0].fare.total).toBe(9607.5);
  });

  it('prices a local rental package by hours, without a drop', async () => {
    const res = await quote({
      serviceType: 'local_rental',
      drop: undefined,
      hours: 10,
    }).expect(201);
    expect(res.body.distanceSource).toBe('package');
    // 2200 + 2 extra hours × 200 = 2600, + 5% = 2730
    expect(res.body.options[0].fare.total).toBe(2730);
  });

  it('rejects trips the platform does not serve', async () => {
    const airport = await quote({ serviceType: 'airport' }).expect(400);
    expect(airport.body.message).toBe(
      'This service is not available in the pickup city',
    );
    await quote({ pickup: { ...BENGALURU_CENTRE, cityId: bengaluru } }).expect(
      400,
    );
    await quote({ pickup: CHENNAI_AIRPORT }).expect(400); // no cityId
    await quote({ drop: undefined }).expect(400);
    await quote({ serviceType: 'local_rental', drop: undefined }).expect(400); // no hours
  });

  it('checks the pickup time and round trip dates', async () => {
    const soon = await quote({
      pickupAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    }).expect(400);
    expect(soon.body.message).toBe(
      'Pickup must be at least 120 minutes from now',
    );
    await quote({ pickupAt: inDays(120) }).expect(400);
    await quote({ serviceType: 'round_trip' }).expect(400); // no returnAt
    await quote({
      serviceType: 'round_trip',
      pickupAt: inDays(3),
      returnAt: inDays(2),
    }).expect(400);
  });

  it('validates the body', async () => {
    await quote({
      pickup: { address: '', latitude: 200, longitude: 0 },
    }).expect(400);
    await quote({ passengers: 0 }).expect(400);
    await http().get('/api/v1/quotes/not-a-uuid').expect(400);
    await http()
      .get('/api/v1/quotes/018f0000-0000-7000-8000-000000000000')
      .expect(404);
  });

  it('never trusts a distance sent by the app', async () => {
    const res = await quote({ distanceKm: 1 }).expect(201);
    expect(res.body.distanceKm).toBe(300);
  });
});
