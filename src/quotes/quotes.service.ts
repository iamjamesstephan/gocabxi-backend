import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gte } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import {
  cities,
  cityServiceTypes,
  quotes,
  serviceTypes,
  vehicleCategories,
  type Quote,
} from '../database/schema.js';
import { DistanceService } from '../maps/distance.service.js';
import {
  calculateFare,
  type FareBreakdown,
} from '../pricing/fare-calculator.js';
import {
  fareView,
  PricingService,
  withDefaults,
} from '../pricing/pricing.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { CreateQuoteDto } from './quotes.dto.js';
import { tripDays } from './trip-days.js';

/** How long a quote's fares hold (the booking must be made within it). */
export const QUOTE_TTL_MINUTES = 15;
export const MAX_ADVANCE_DAYS = 90;
export const MAX_TRIP_DAYS = 30;

/** Vehicle details stored with each option, so a quote reads the same later. */
export interface VehicleSnapshot {
  id: string;
  name: string;
  examples: string | null;
  seatingCapacity: number;
  luggageCapacity: number;
  hasAc: boolean;
  fuelTypes: string[];
  imageUrl: string | null;
}

export interface QuoteOption {
  vehicleCategory: VehicleSnapshot;
  pricingRuleId: string;
  /** Amounts in paise. */
  fare: FareBreakdown;
}

@Injectable()
export class QuotesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly pricing: PricingService,
    private readonly settings: SettingsService,
    private readonly distance: DistanceService,
  ) {}

  async create(body: CreateQuoteDto, ipAddress?: string) {
    const now = new Date();
    const service = await this.activeService(body.serviceType);
    const isRental = service.key === 'local_rental';
    const isRoundTrip = service.key === 'round_trip';

    // Where.
    if (!body.pickup.cityId) {
      throw new BadRequestException('pickup.cityId is required');
    }
    await this.checkCityOffers(body.pickup.cityId, service.id);
    if (!isRental && !body.drop) {
      throw new BadRequestException('drop is required for this service');
    }
    if (body.drop?.cityId) await this.checkCityActive(body.drop.cityId, 'drop');
    if (isRental && !body.hours) {
      throw new BadRequestException('hours is required for local rental');
    }

    // When.
    const pickupAt = new Date(body.pickupAt);
    const earliest = new Date(now.getTime() + service.minLeadMinutes * 60_000);
    if (pickupAt < earliest) {
      throw new BadRequestException(
        `Pickup must be at least ${service.minLeadMinutes} minutes from now`,
      );
    }
    if (pickupAt.getTime() > now.getTime() + MAX_ADVANCE_DAYS * 86_400_000) {
      throw new BadRequestException(
        `Pickup can be at most ${MAX_ADVANCE_DAYS} days ahead`,
      );
    }
    let returnAt: Date | null = null;
    let days = 1;
    if (isRoundTrip) {
      if (!body.returnAt) {
        throw new BadRequestException('returnAt is required for a round trip');
      }
      returnAt = new Date(body.returnAt);
      if (returnAt <= pickupAt) {
        throw new BadRequestException('returnAt must be after pickupAt');
      }
      days = tripDays(pickupAt, returnAt);
      if (days > MAX_TRIP_DAYS) {
        throw new BadRequestException(
          `A round trip can be at most ${MAX_TRIP_DAYS} days`,
        );
      }
    }

    // How far: worked out here, never taken from the app.
    let distanceKm = 0;
    let distanceSource = 'package';
    if (!isRental) {
      const route = await this.distance.drivingKm(body.pickup, body.drop!);
      distanceKm = isRoundTrip ? route.km * 2 : route.km;
      distanceSource = route.source;
    }

    // Which vehicles, at what fare.
    const passengers = body.passengers ?? 1;
    const vehicles = await this.db
      .select()
      .from(vehicleCategories)
      .where(
        and(
          eq(vehicleCategories.isActive, true),
          gte(vehicleCategories.seatingCapacity, passengers),
        ),
      )
      .orderBy(asc(vehicleCategories.sortOrder));
    const defaults = await this.settings.pricingDefaults();
    const options: QuoteOption[] = [];
    for (const v of vehicles) {
      const rule = await this.pricing.findApplicableRule({
        serviceTypeId: service.id,
        vehicleCategoryId: v.id,
        cityId: body.pickup.cityId,
        destinationCityId: body.drop?.cityId,
        at: pickupAt,
      });
      if (!rule) continue; // not offered: no price for it
      options.push({
        vehicleCategory: {
          id: v.id,
          name: v.name,
          examples: v.examples,
          seatingCapacity: v.seatingCapacity,
          luggageCapacity: v.luggageCapacity,
          hasAc: v.hasAc,
          fuelTypes: v.fuelTypes,
          imageUrl: v.imageUrl,
        },
        pricingRuleId: rule.id,
        fare: calculateFare(withDefaults(rule, defaults), {
          distanceKm,
          pickupAt,
          days,
          hours: body.hours,
        }),
      });
    }
    options.sort((a, b) => a.fare.totalPaise - b.fare.totalPaise);

    const [quote] = await this.db
      .insert(quotes)
      .values({
        serviceTypeId: service.id,
        pickupCityId: body.pickup.cityId,
        dropCityId: body.drop?.cityId ?? null,
        pickup: this.location(body.pickup),
        drop: body.drop ? this.location(body.drop) : null,
        pickupAt,
        returnAt,
        hours: body.hours ?? null,
        passengers,
        distanceKm,
        distanceSource,
        options,
        ipAddress: ipAddress ?? null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + QUOTE_TTL_MINUTES * 60_000),
      })
      .returning();
    return this.view(quote, service.key, days);
  }

  async get(id: string) {
    const [row] = await this.db
      .select({ quote: quotes, serviceType: serviceTypes.key })
      .from(quotes)
      .innerJoin(serviceTypes, eq(serviceTypes.id, quotes.serviceTypeId))
      .where(eq(quotes.id, id));
    if (!row) throw new NotFoundException('Quote not found');
    const days = row.quote.returnAt
      ? tripDays(row.quote.pickupAt, row.quote.returnAt)
      : 1;
    return this.view(row.quote, row.serviceType, days);
  }

  /** The quote as the API shows it: rupees, cheapest first. */
  private view(quote: Quote, serviceType: string, days: number) {
    const options = quote.options as QuoteOption[];
    return {
      id: quote.id,
      expiresAt: quote.expiresAt,
      isExpired: quote.expiresAt.getTime() <= Date.now(),
      serviceType,
      pickup: { ...(quote.pickup as object), cityId: quote.pickupCityId },
      drop: quote.drop
        ? { ...(quote.drop as object), cityId: quote.dropCityId }
        : null,
      pickupAt: quote.pickupAt,
      returnAt: quote.returnAt,
      days,
      hours: quote.hours,
      passengers: quote.passengers,
      distanceKm: quote.distanceKm,
      distanceSource: quote.distanceSource,
      optionCount: options.length,
      options: options.map((o) => ({
        vehicleCategory: o.vehicleCategory,
        fare: fareView(o.fare),
      })),
    };
  }

  private location(l: {
    address: string;
    latitude: number;
    longitude: number;
  }) {
    return {
      address: l.address.trim(),
      latitude: l.latitude,
      longitude: l.longitude,
    };
  }

  private async activeService(key: string) {
    const [service] = await this.db
      .select()
      .from(serviceTypes)
      .where(and(eq(serviceTypes.key, key), eq(serviceTypes.isActive, true)));
    if (!service) {
      throw new BadRequestException('This service is not available');
    }
    return service;
  }

  private async checkCityActive(cityId: string, which: string) {
    const [city] = await this.db
      .select({ id: cities.id })
      .from(cities)
      .where(and(eq(cities.id, cityId), eq(cities.isActive, true)));
    if (!city) throw new BadRequestException(`${which} city is not served`);
  }

  private async checkCityOffers(cityId: string, serviceTypeId: string) {
    await this.checkCityActive(cityId, 'pickup');
    const [offered] = await this.db
      .select({ cityId: cityServiceTypes.cityId })
      .from(cityServiceTypes)
      .where(
        and(
          eq(cityServiceTypes.cityId, cityId),
          eq(cityServiceTypes.serviceTypeId, serviceTypeId),
        ),
      );
    if (!offered) {
      throw new BadRequestException(
        'This service is not available in the pickup city',
      );
    }
  }
}
