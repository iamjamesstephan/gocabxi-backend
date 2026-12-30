import { detailProblems } from './document-types.js';

describe('detailProblems', () => {
  const today = '2027-01-15';
  it('accepts a valid licence', () => {
    expect(
      detailProblems(
        'driver',
        {
          type: 'driving_licence',
          issueDate: '2020-01-01',
          expiryDate: '2040-01-01',
        },
        today,
      ),
    ).toBeNull();
  });
  it('knows the types of each owner', () => {
    expect(
      detailProblems(
        'vehicle',
        { type: 'driving_licence', expiryDate: '2030-01-01' },
        today,
      ),
    ).toMatch(/^type must be one of: rc,/);
  });
  it('needs an expiry on documents that lapse', () => {
    expect(detailProblems('vehicle', { type: 'insurance' }, today)).toBe(
      'expiryDate is required for this document',
    );
    expect(detailProblems('vehicle', { type: 'rc' }, today)).toBeNull();
  });
  it('refuses expired or impossible dates', () => {
    expect(
      detailProblems(
        'vehicle',
        { type: 'permit', expiryDate: '2027-01-14' },
        today,
      ),
    ).toBe('This document has expired');
    expect(
      detailProblems(
        'vehicle',
        { type: 'permit', expiryDate: '2027-01-15' },
        today,
      ),
    ).toBeNull();
    expect(
      detailProblems('vendor', { type: 'pan', issueDate: '2027-02-01' }, today),
    ).toBe('issueDate cannot be in the future');
    expect(
      detailProblems(
        'vendor',
        { type: 'pan', issueDate: '2026-01-01', expiryDate: '2027-01-15' },
        today,
      ),
    ).toBeNull();
  });
});
