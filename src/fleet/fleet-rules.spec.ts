import {
  canFleetTransition,
  compliance,
  maskId,
  normalizeLicense,
  normalizeRegistration,
} from './fleet-rules.js';

describe('fleet rules', () => {
  it('normalises Indian registration numbers', () => {
    expect(normalizeRegistration('tn 01 ab 1234')).toBe('TN01AB1234');
    expect(normalizeRegistration('KA-05-MH-9')).toBe('KA05MH9');
    expect(normalizeRegistration('22 BH 1234 AA')).toBe('22BH1234AA');
    expect(normalizeRegistration('HELLO')).toBeNull();
    expect(normalizeRegistration('TN01AB12345')).toBeNull();
  });

  it('normalises licence numbers and masks ids', () => {
    expect(normalizeLicense('tn-0120 1100 12345')).toBe('TN0120110012345');
    expect(maskId('1234 5678 9012')).toBe('••••9012');
    expect(maskId(null)).toBeNull();
  });

  it('allows the verification flow', () => {
    expect(canFleetTransition('pending', 'active')).toBe(true);
    expect(canFleetTransition('rejected', 'pending')).toBe(true);
    expect(canFleetTransition('active', 'suspended')).toBe(true);
    expect(canFleetTransition('rejected', 'active')).toBe(false);
    expect(canFleetTransition('deactivated', 'active')).toBe(false);
  });

  it('flags expired and soon-expiring documents by IST date', () => {
    // 10 Jan 2027, 23:30 IST
    const now = new Date('2027-01-10T18:00:00Z');
    expect(
      compliance(
        {
          license: '2027-01-10', // valid through today
          insurance: '2027-01-09',
          permit: '2027-02-05',
          fitness: '2027-06-01',
          puc: null,
        },
        now,
      ),
    ).toEqual({
      ok: false,
      expired: ['insurance'],
      expiringSoon: ['license', 'permit'],
    });
  });
});
