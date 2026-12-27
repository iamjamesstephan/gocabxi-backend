import {
  canVendorTransition,
  newVendorCode,
  submissionProblems,
} from './vendor-status.js';

describe('vendor status', () => {
  it('follows the onboarding flow', () => {
    expect(canVendorTransition('draft', 'submitted')).toBe(true);
    expect(canVendorTransition('submitted', 'under_review')).toBe(true);
    expect(canVendorTransition('under_review', 'approved')).toBe(true);
    expect(canVendorTransition('approved', 'active')).toBe(true);
    expect(canVendorTransition('active', 'suspended')).toBe(true);
    expect(canVendorTransition('suspended', 'active')).toBe(true);
  });

  it('sends a rejection back for resubmission and keeps deactivation final', () => {
    expect(canVendorTransition('under_review', 'rejected')).toBe(true);
    expect(canVendorTransition('rejected', 'submitted')).toBe(true);
    expect(canVendorTransition('rejected', 'active')).toBe(false);
    expect(canVendorTransition('draft', 'active')).toBe(false);
    expect(canVendorTransition('deactivated', 'active')).toBe(false);
  });

  it('makes readable codes', () => {
    expect(newVendorCode()).toMatch(/^VND-[2-9A-HJ-NP-Z]{6}$/);
  });

  it('lists every missing item for submission', () => {
    expect(
      submissionProblems({
        legalName: null,
        businessType: 'llp',
        address: { line1: 'x', city: 'Chennai' },
        pan: 'ABCDE1234F',
        bank: { accountHolderName: 'A', accountNumber: '123456789' },
        cityCount: 1,
        serviceCount: 0,
        vehicleCategoryCount: 1,
      }),
    ).toEqual([
      'legalName is required',
      'address.state is required',
      'address.pincode is required',
      'bank.ifsc is required',
      'At least one service type is required',
    ]);
  });
});
