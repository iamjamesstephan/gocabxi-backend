import { randomInt } from 'node:crypto';

export type VendorStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'active'
  | 'suspended'
  | 'deactivated';

/** Vendor UI §5 and SRS §12.1. Deactivated is final. */
export const VENDOR_TRANSITIONS: Record<VendorStatus, readonly VendorStatus[]> =
  {
    draft: ['submitted', 'deactivated'],
    submitted: ['under_review', 'approved', 'rejected', 'deactivated'],
    under_review: ['approved', 'rejected', 'deactivated'],
    rejected: ['submitted', 'deactivated'],
    approved: ['active', 'suspended', 'deactivated'],
    active: ['suspended', 'deactivated'],
    suspended: ['active', 'deactivated'],
    deactivated: [],
  };

export const canVendorTransition = (from: VendorStatus, to: VendorStatus) =>
  VENDOR_TRANSITIONS[from].includes(to);

/** Statuses in which the vendor may still edit everything and submit. */
export const VENDOR_EDITABLE: readonly VendorStatus[] = ['draft', 'rejected'];

/** Changes that need a reason (shown to the vendor). */
export const REASON_REQUIRED: readonly VendorStatus[] = [
  'rejected',
  'suspended',
  'deactivated',
];

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** e.g. `VND-7KQ4M2`; callers retry on a collision. */
export function newVendorCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `VND-${code}`;
}

/** What is still missing before a vendor can submit for review. */
export function submissionProblems(v: {
  legalName: string | null;
  businessType: string | null;
  address: unknown;
  pan: string | null;
  bank: unknown;
  cityCount: number;
  serviceCount: number;
  vehicleCategoryCount: number;
}): string[] {
  const problems: string[] = [];
  const address = (v.address ?? {}) as Record<string, string | undefined>;
  const bank = (v.bank ?? {}) as Record<string, string | undefined>;
  if (!v.legalName) problems.push('legalName is required');
  if (!v.businessType) problems.push('businessType is required');
  for (const f of ['line1', 'city', 'state', 'pincode']) {
    if (!address[f]) problems.push(`address.${f} is required`);
  }
  if (!v.pan) problems.push('pan is required');
  for (const f of ['accountHolderName', 'accountNumber', 'ifsc']) {
    if (!bank[f]) problems.push(`bank.${f} is required`);
  }
  if (v.cityCount === 0) problems.push('At least one service city is required');
  if (v.serviceCount === 0)
    problems.push('At least one service type is required');
  if (v.vehicleCategoryCount === 0) {
    problems.push('At least one vehicle category is required');
  }
  return problems;
}
