import { addMinutes, newTicketNumber, raisePriority } from './support-rules.js';

describe('support rules', () => {
  it('raises priority one step, up to critical', () => {
    expect(raisePriority('low')).toBe('medium');
    expect(raisePriority('high')).toBe('critical');
    expect(raisePriority('critical')).toBe('critical');
  });

  it('makes ticket numbers like TKT-XXXXXX', () => {
    expect(newTicketNumber()).toMatch(/^TKT-[2-9A-HJ-NP-Z]{6}$/);
  });

  it('adds minutes', () => {
    expect(addMinutes(new Date('2026-12-29T00:00:00Z'), 90).toISOString()).toBe(
      '2026-12-29T01:30:00.000Z',
    );
  });
});
