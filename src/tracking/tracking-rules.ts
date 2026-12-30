/** Trip stages during which the driver's position is recorded and shown. */
export const TRACKED = ['en_route', 'arrived', 'started'] as const;
export type TrackedStage = (typeof TRACKED)[number];

/** No fix for this long while tracked: the app shows "signal lost". */
export const STALE_AFTER_MINUTES = 5;
/** GPS points are deleted after this many days. */
export const RETENTION_DAYS = 90;
/** Points per request (the app sends what it buffered while offline). */
export const MAX_POINTS = 100;

/** Roads are longer than the straight line; city traffic is slow. */
const ROAD_FACTOR = 1.3;
const AVERAGE_KMH = 30;
/** Fixes less accurate than this don't count towards the GPS distance. */
const MAX_ACCURACY_M = 100;
/** Faster than this between two fixes is a GPS jump, not driving. */
const MAX_PLAUSIBLE_KMH = 150;

export interface Point {
  latitude: number;
  longitude: number;
  accuracyM?: number | null;
  recordedAt: Date;
}

/** Great-circle distance in km. */
export function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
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

/** Rough minutes to drive to `to`: straight line × road factor at city speed. */
export function etaMinutes(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const km = haversineKm(from, to) * ROAD_FACTOR;
  return Math.max(1, Math.round((km / AVERAGE_KMH) * 60));
}

/** Km driven along the points, skipping inaccurate fixes and GPS jumps. */
export function pathKm(points: Point[]): number {
  const good = points
    .filter((p) => p.accuracyM == null || p.accuracyM <= MAX_ACCURACY_M)
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  let km = 0;
  let last: Point | null = null;
  for (const p of good) {
    if (last) {
      const d = haversineKm(last, p);
      const hours =
        (p.recordedAt.getTime() - last.recordedAt.getTime()) / 3_600_000;
      if (hours > 0 && d / hours > MAX_PLAUSIBLE_KMH) continue; // a jump: skip p
      km += d;
    }
    last = p;
  }
  return Math.round(km * 10) / 10;
}
