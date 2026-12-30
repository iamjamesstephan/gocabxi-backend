import { etaMinutes, haversineKm, pathKm } from './tracking-rules.js';

const tNagar = { latitude: 13.0418, longitude: 80.2341 };
const airport = { latitude: 12.9941, longitude: 80.1709 };

describe('haversineKm', () => {
  it('measures the straight line', () => {
    expect(haversineKm(tNagar, airport)).toBeCloseTo(8.66, 2);
    expect(haversineKm(tNagar, tNagar)).toBe(0);
  });
});

describe('etaMinutes', () => {
  it('estimates city driving time, at least a minute', () => {
    expect(etaMinutes(tNagar, airport)).toBe(23); // 8.66 km × 1.3 at 30 km/h
    expect(etaMinutes(tNagar, tNagar)).toBe(1);
  });
});

describe('pathKm', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 30, 4, min));
  it('adds up the legs, skipping inaccurate fixes and jumps', () => {
    const points = [
      { ...tNagar, recordedAt: at(0) },
      { latitude: 13.0, longitude: 80.2, accuracyM: 900, recordedAt: at(5) }, // inaccurate
      { latitude: 15.0, longitude: 80.2, recordedAt: at(6) }, // 220 km in a minute
      { ...airport, recordedAt: at(20) },
    ];
    expect(pathKm(points)).toBe(8.7);
  });
});
