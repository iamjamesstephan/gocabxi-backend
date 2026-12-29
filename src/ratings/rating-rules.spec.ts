import { average, cleanRating } from './rating-rules.js';

describe('cleanRating', () => {
  it('keeps known aspects and tags, drops duplicate tags and blank comments', () => {
    expect(
      cleanRating({
        stars: 4,
        aspects: { punctuality: 5, cleanliness: 3 },
        tags: ['on_time', 'on_time', 'clean_car'],
        comment: '   ',
      }),
    ).toEqual({
      stars: 4,
      aspects: { punctuality: 5, cleanliness: 3 },
      tags: ['on_time', 'clean_car'],
      comment: null,
    });
  });

  it('refuses stars or scores outside 1–5 and unknown keys', () => {
    expect(() => cleanRating({ stars: 0 })).toThrow(
      'stars must be a whole number from 1 to 5',
    );
    expect(() => cleanRating({ stars: 4.5 })).toThrow(
      'stars must be a whole number from 1 to 5',
    );
    expect(() =>
      cleanRating({ stars: 4, aspects: { punctuality: 6 } }),
    ).toThrow('punctuality must be a whole number from 1 to 5');
    expect(() => cleanRating({ stars: 4, aspects: { music: 5 } })).toThrow(
      'Unknown aspect music',
    );
    expect(() => cleanRating({ stars: 4, tags: ['great'] })).toThrow(
      'Unknown tag great',
    );
  });
});

describe('average', () => {
  it('rounds to one decimal, or null without ratings', () => {
    expect(average(14, 3)).toBe(4.7);
    expect(average(0, 0)).toBeNull();
  });
});
