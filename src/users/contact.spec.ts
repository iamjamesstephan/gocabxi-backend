import { maskMobile, normalizeEmail, normalizeMobile } from './contact.js';

describe('contact normalisation', () => {
  it.each([
    ['+91 98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['(+1) 415.555.0100', '+14155550100'],
  ])('normalises mobile %s', (input, expected) => {
    expect(normalizeMobile(input)).toBe(expected);
  });

  it.each(['9876543210', '+0123456789', '+91 98', 'abc'])(
    'rejects mobile %s',
    (input) => {
      expect(normalizeMobile(input)).toBeNull();
    },
  );

  it('normalises and validates email', () => {
    expect(normalizeEmail('  Owner@GoCabxi.COM ')).toBe('owner@gocabxi.com');
    expect(normalizeEmail('not-an-email')).toBeNull();
  });

  it('masks a mobile for logs', () => {
    expect(maskMobile('+919876543210')).toBe('+91******3210');
  });
});
