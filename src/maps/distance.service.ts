import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface RouteDistance {
  km: number;
  source: 'google' | 'estimate';
}

/** Roads are longer than the straight line; a common rule of thumb for India. */
export const ROAD_FACTOR = 1.3;

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) *
      Math.cos(rad(b.latitude)) *
      Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Straight line × road factor, to 0.1 km. */
export function estimateRoadKm(a: LatLng, b: LatLng): number {
  return Math.round(haversineKm(a, b) * ROAD_FACTOR * 10) / 10;
}

/**
 * Driving distance between two points (SRS PRICE-004: approved map distance).
 * Uses the Google Distance Matrix API when GOOGLE_MAPS_API_KEY is set, and
 * falls back to an estimate (straight line × 1.3) without a key or when Google
 * fails, saying which it used.
 */
@Injectable()
export class DistanceService {
  private readonly logger = new Logger('Distance');

  constructor(private readonly config: ConfigService) {}

  async drivingKm(from: LatLng, to: LatLng): Promise<RouteDistance> {
    const key = this.config.get<string>('GOOGLE_MAPS_API_KEY');
    if (key) {
      try {
        return { km: await this.google(from, to, key), source: 'google' };
      } catch (error) {
        this.logger.warn(
          `Google distance failed, using an estimate: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { km: estimateRoadKm(from, to), source: 'estimate' };
  }

  private async google(from: LatLng, to: LatLng, key: string): Promise<number> {
    const params = new URLSearchParams({
      origins: `${from.latitude},${from.longitude}`,
      destinations: `${to.latitude},${to.longitude}`,
      mode: 'driving',
      units: 'metric',
      key,
    });
    // The URL carries the API key: never log it.
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/distancematrix/json?${params}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    const body = (await res.json()) as {
      status?: string;
      rows?: {
        elements?: { status?: string; distance?: { value?: number } }[];
      }[];
    };
    const element = body.rows?.[0]?.elements?.[0];
    const meters = element?.distance?.value;
    if (
      body.status !== 'OK' ||
      element?.status !== 'OK' ||
      typeof meters !== 'number'
    ) {
      throw new Error(`status ${body.status}/${element?.status}`);
    }
    return Math.round(meters / 100) / 10;
  }
}
