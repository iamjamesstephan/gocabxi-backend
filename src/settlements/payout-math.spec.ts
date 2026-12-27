import { newSettlementReference, vendorPayout } from './payout-math.js';

const commission = (bp: number, min = 0) => ({
  model: 'commission',
  commissionBp: bp,
  fixedPayoutPaise: null,
  minimumPayoutPaise: min,
});

describe('vendorPayout', () => {
  it('takes the commission off the fare and adds reimbursements', () => {
    // ₹1680 fare, 15% commission = ₹252; ₹120 toll back
    expect(vendorPayout(168_000, 12_000, commission(1500))).toEqual({
      commissionPaise: 25_200,
      payoutPaise: 142_800 + 12_000,
    });
  });

  it('rounds the commission to the paisa', () => {
    expect(vendorPayout(10_001, 0, commission(1250))).toEqual({
      commissionPaise: 1_250,
      payoutPaise: 8_751,
    });
  });

  it('pays the fixed payout whatever the fare', () => {
    const terms = {
      model: 'fixed_payout',
      commissionBp: null,
      fixedPayoutPaise: 150_000,
      minimumPayoutPaise: 0,
    };
    expect(vendorPayout(168_000, 0, terms)).toEqual({
      commissionPaise: 18_000,
      payoutPaise: 150_000,
    });
  });

  it('never pays less than the minimum payout (GoCabxi covers the gap)', () => {
    expect(vendorPayout(40_000, 0, commission(2000, 50_000))).toEqual({
      commissionPaise: -10_000,
      payoutPaise: 50_000,
    });
  });

  it('never pays a negative amount for the trip', () => {
    expect(vendorPayout(-5_000, 2_000, commission(1000))).toEqual({
      commissionPaise: -5_000,
      payoutPaise: 2_000,
    });
  });
});

describe('newSettlementReference', () => {
  it('looks like STL-XXXXXX', () => {
    expect(newSettlementReference()).toMatch(/^STL-[2-9A-HJ-NP-Z]{6}$/);
  });
});
