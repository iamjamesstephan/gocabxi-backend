export type OwnerType = 'vendor' | 'driver' | 'vehicle';
export const OWNER_TYPES: OwnerType[] = ['vendor', 'driver', 'vehicle'];

/** The documents each owner can upload (Vendor UI §2, §11, §17; Driver UI §3-4). */
export const DOCUMENT_TYPES: Record<OwnerType, Record<string, string>> = {
  vendor: {
    business_registration: 'Business Registration Certificate',
    gst_certificate: 'GST Certificate',
    pan: 'PAN',
    owner_id: 'Owner / Authorized Person ID',
    address_proof: 'Address Proof',
    bank_proof: 'Bank Proof / Cancelled Cheque',
    other: 'Other',
  },
  driver: {
    driving_licence: 'Driving Licence',
    government_id: 'Government ID',
    police_verification: 'Police Verification',
    address_proof: 'Address Proof',
    medical_certificate: 'Medical Certificate',
    driver_agreement: 'Driver Agreement',
    other: 'Other',
  },
  vehicle: {
    rc: 'Registration Certificate (RC)',
    insurance: 'Insurance',
    permit: 'Permit',
    fitness: 'Fitness Certificate',
    puc: 'Pollution Under Control (PUC)',
    other: 'Other',
  },
};

/** These lapse, so their expiry date is required. */
export const EXPIRY_REQUIRED = new Set([
  'driving_licence',
  'insurance',
  'permit',
  'fitness',
  'puc',
]);

/** Permission module of each owner type. */
export const OWNER_MODULE: Record<
  OwnerType,
  'vendors' | 'drivers' | 'vehicles'
> = {
  vendor: 'vendors',
  driver: 'drivers',
  vehicle: 'vehicles',
};

export interface DocumentFile {
  side: 'front' | 'back';
  key: string;
  contentType: string;
  sizeBytes: number;
}

/** Problems with the details given, or none. Dates are `YYYY-MM-DD`, IST. */
export function detailProblems(
  owner: OwnerType,
  input: { type: string; issueDate?: string; expiryDate?: string },
  today: string,
): string | null {
  if (!DOCUMENT_TYPES[owner][input.type])
    return `type must be one of: ${Object.keys(DOCUMENT_TYPES[owner]).join(', ')}`;
  if (EXPIRY_REQUIRED.has(input.type) && !input.expiryDate)
    return 'expiryDate is required for this document';
  if (input.issueDate && input.issueDate > today)
    return 'issueDate cannot be in the future';
  if (input.expiryDate && input.expiryDate < today)
    return 'This document has expired';
  if (input.issueDate && input.expiryDate && input.expiryDate < input.issueDate)
    return 'expiryDate must be after issueDate';
  return null;
}
