/** Average speed used to estimate how long a trip keeps a driver busy. */
export const PLANNING_SPEED_KMPH = 40;
/** Time added after a trip before the driver can take the next one. */
export const TURNAROUND_MS = 60 * 60_000;

export interface TripTimes {
  pickupAt: Date;
  returnAt: Date | null;
  hours: number | null;
  distanceKm: number;
}

/**
 * When a trip is expected to keep its driver and vehicle busy: until the
 * return time (round trip), the booked hours (rental) or the drive time at
 * 40 km/h (at least an hour), plus an hour to turn around.
 */
export function busyWindow(trip: TripTimes): { from: Date; to: Date } {
  const start = trip.pickupAt.getTime();
  const end = trip.returnAt
    ? trip.returnAt.getTime()
    : trip.hours
      ? start + trip.hours * 3_600_000
      : start + Math.max(1, trip.distanceKm / PLANNING_SPEED_KMPH) * 3_600_000;
  return { from: trip.pickupAt, to: new Date(end + TURNAROUND_MS) };
}

/** Whether two trips would need the same driver or vehicle at once (BR-007). */
export function tripsOverlap(a: TripTimes, b: TripTimes): boolean {
  const x = busyWindow(a);
  const y = busyWindow(b);
  return x.from < y.to && y.from < x.to;
}
