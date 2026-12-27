import { busyWindow, tripsOverlap } from './dispatch-rules.js';

const at = (iso: string) => new Date(`${iso}+05:30`);
const trip = (pickup: string, extra: object = {}) => ({
  pickupAt: at(pickup),
  returnAt: null,
  hours: null,
  distanceKm: 120,
  ...extra,
});

describe('dispatch rules', () => {
  it('estimates the busy window per service', () => {
    // 120 km at 40 km/h = 3 h, + 1 h turnaround
    expect(busyWindow(trip('2027-01-10T08:00:00')).to).toEqual(
      at('2027-01-10T12:00:00'),
    );
    // short trip: at least 1 h
    expect(
      busyWindow(trip('2027-01-10T08:00:00', { distanceKm: 5 })).to,
    ).toEqual(at('2027-01-10T10:00:00'));
    // rental: booked hours
    expect(busyWindow(trip('2027-01-10T08:00:00', { hours: 8 })).to).toEqual(
      at('2027-01-10T17:00:00'),
    );
    // round trip: until return
    expect(
      busyWindow(
        trip('2027-01-10T08:00:00', { returnAt: at('2027-01-12T20:00:00') }),
      ).to,
    ).toEqual(at('2027-01-12T21:00:00'));
  });

  it('finds overlapping trips', () => {
    const morning = trip('2027-01-10T08:00:00'); // busy until 12:00
    expect(tripsOverlap(morning, trip('2027-01-10T11:30:00'))).toBe(true);
    expect(tripsOverlap(morning, trip('2027-01-10T12:00:00'))).toBe(false);
    expect(tripsOverlap(morning, trip('2027-01-10T06:30:00'))).toBe(true); // ends 10:30
  });
});
