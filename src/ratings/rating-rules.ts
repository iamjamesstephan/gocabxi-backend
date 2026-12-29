import { BadRequestException } from '@nestjs/common';

/** Optional 1–5 scores alongside the overall stars (structured feedback, CUS-APP-009). */
export const ASPECTS = [
  ['driver_behaviour', 'Driver behaviour'],
  ['punctuality', 'Punctuality'],
  ['driving', 'Safe driving'],
  ['cleanliness', 'Vehicle cleanliness'],
  ['value', 'Value for money'],
] as const;

/** Quick chips the app shows; positive ones for 4–5 stars, the rest for 1–3. */
export const TAGS = [
  ['polite', 'Polite driver', 'positive'],
  ['on_time', 'On time', 'positive'],
  ['safe_driving', 'Safe driving', 'positive'],
  ['clean_car', 'Clean car', 'positive'],
  ['knew_route', 'Knew the route', 'positive'],
  ['helpful_luggage', 'Helped with luggage', 'positive'],
  ['late', 'Late pickup', 'negative'],
  ['rude', 'Rude behaviour', 'negative'],
  ['unsafe_driving', 'Unsafe driving', 'negative'],
  ['dirty_car', 'Car not clean', 'negative'],
  ['wrong_route', 'Wrong or long route', 'negative'],
  ['ac_not_working', 'AC not working', 'negative'],
  ['asked_extra_money', 'Asked for extra money', 'negative'],
  ['different_vehicle', 'Different vehicle than booked', 'negative'],
] as const;

/** Days after the trip ends during which it can be rated or the rating changed. */
export const RATING_WINDOW_DAYS = 14;
/** At or below this, a support ticket is opened for follow-up. */
export const LOW_RATING = 2;

const ASPECT_KEYS = new Set<string>(ASPECTS.map(([k]) => k));
const TAG_KEYS = new Set<string>(TAGS.map(([k]) => k));

export interface RatingInput {
  stars: number;
  aspects?: Record<string, number>;
  tags?: string[];
  comment?: string;
}

export interface CleanRating {
  stars: number;
  aspects: Record<string, number>;
  tags: string[];
  comment: string | null;
}

const isScore = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;

/** Checks and normalises a rating; unknown aspects or tags are refused. */
export function cleanRating(input: RatingInput): CleanRating {
  if (!isScore(input.stars)) {
    throw new BadRequestException('stars must be a whole number from 1 to 5');
  }
  const aspects: Record<string, number> = {};
  for (const [key, value] of Object.entries(input.aspects ?? {})) {
    if (!ASPECT_KEYS.has(key)) {
      throw new BadRequestException(
        `Unknown aspect ${key}; use ${[...ASPECT_KEYS].join(', ')}`,
      );
    }
    if (!isScore(value)) {
      throw new BadRequestException(
        `${key} must be a whole number from 1 to 5`,
      );
    }
    aspects[key] = value;
  }
  const tags = [...new Set(input.tags ?? [])];
  for (const tag of tags) {
    if (!TAG_KEYS.has(tag)) throw new BadRequestException(`Unknown tag ${tag}`);
  }
  const comment = input.comment?.trim() || null;
  return { stars: input.stars, aspects, tags, comment };
}

/** Average to one decimal, or null with no ratings. */
export function average(total: number, count: number): number | null {
  return count > 0 ? Math.round((total / count) * 10) / 10 : null;
}
