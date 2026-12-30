import { creditNoteNumber } from './credit-notes.service.js';

describe('creditNoteNumber', () => {
  it('is a series of its own within 16 characters', () => {
    const n = creditNoteNumber('2026-27', 42);
    expect(n).toBe('GCN/2627/000042');
    expect(n.length).toBeLessThanOrEqual(16);
  });
});
