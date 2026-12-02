import type { ConfigService } from '@nestjs/config';
import {
  DistanceService,
  estimateRoadKm,
  haversineKm,
} from './distance.service.js';

const CHENNAI = { latitude: 13.0827, longitude: 80.2707 };
const BENGALURU = { latitude: 12.9716, longitude: 77.5946 };

const config = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe('distance', () => {
  it('measures the straight line and estimates the road distance', () => {
    const straight = haversineKm(CHENNAI, BENGALURU);
    expect(straight).toBeGreaterThan(285);
    expect(straight).toBeLessThan(295);
    expect(estimateRoadKm(CHENNAI, BENGALURU)).toBeCloseTo(straight * 1.3, 0);
  });

  describe('DistanceService', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('estimates without a Google key', async () => {
      const result = await new DistanceService(config({})).drivingKm(
        CHENNAI,
        BENGALURU,
      );
      expect(result.source).toBe('estimate');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('uses Google driving distance when configured', async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'OK',
            rows: [
              { elements: [{ status: 'OK', distance: { value: 346_123 } }] },
            ],
          }),
        ),
      );
      const result = await new DistanceService(
        config({ GOOGLE_MAPS_API_KEY: 'k' }),
      ).drivingKm(CHENNAI, BENGALURU);
      expect(result).toEqual({ km: 346.1, source: 'google' });
      const url = new URL(fetchMock.mock.calls[0][0] as string);
      expect(url.searchParams.get('mode')).toBe('driving');
    });

    it('falls back to the estimate when Google fails', async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ status: 'REQUEST_DENIED', rows: [] })),
      );
      const result = await new DistanceService(
        config({ GOOGLE_MAPS_API_KEY: 'k' }),
      ).drivingKm(CHENNAI, BENGALURU);
      expect(result.source).toBe('estimate');
    });
  });
});
