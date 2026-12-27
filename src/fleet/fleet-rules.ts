import { istDate } from '../quotes/trip-days.js';

export type FleetStatus =
  'pending' | 'active' | 'rejected' | 'suspended' | 'deactivated';

/**
 * pending → active (approved) or rejected; rejected → pending (fixed and
 * resubmitted); active ⇄ suspended; any → deactivated (final).
 */
export const FLEET_TRANSITIONS: Record<FleetStatus, readonly FleetStatus[]> = {
  pending: ['active', 'rejected', 'deactivated'],
  rejected: ['pending', 'deactivated'],
  active: ['suspended', 'pending', 'deactivated'],
  suspended: ['active', 'deactivated'],
  deactivated: [],
};

export const canFleetTransition = (from: FleetStatus, to: FleetStatus) =>
  FLEET_TRANSITIONS[from].includes(to);

/** Indian driving licence classes (Motor Vehicles Act); `OTHER` for the rest. */
export const LICENSE_CATEGORIES = [
  'LMV',
  'LMV-NT',
  'LMV-TR',
  'TRANS',
  'HMV',
  'HGMV',
  'HPMV',
  'MGV',
  'OTHER',
];
export const GOV_ID_TYPES = ['aadhaar', 'pan', 'voter_id', 'passport', 'other'];
export const VEHICLE_FUEL_TYPES = [
  'petrol',
  'diesel',
  'cng',
  'electric',
  'hybrid',
];

/** `TN 01 AB 1234` → `TN01AB1234`, or null if it isn't an Indian registration. */
export function normalizeRegistration(input: string): string | null {
  const reg = input.toUpperCase().replace(/[\s\-.]/g, '');
  const state = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
  const bharat = /^\d{2}BH\d{4}[A-Z]{1,2}$/;
  return state.test(reg) || bharat.test(reg) ? reg : null;
}

/** `TN-0120 1100 12345` → `TN0120110012345`. */
export function normalizeLicense(input: string): string {
  return input.toUpperCase().replace(/[\s\-]/g, '');
}

/** `1234 5678 9012` → `••••9012`. */
export function maskId(value: string | null): string | null {
  return value ? `••••${value.replace(/\s/g, '').slice(-4)}` : value;
}

/** Days within which an expiry is flagged as coming up. */
export const EXPIRY_WARNING_DAYS = 30;

export interface Compliance {
  /** False if a required document has expired: the driver/vehicle can't be assigned (BR-016). */
  ok: boolean;
  expired: string[];
  expiringSoon: string[];
}

/**
 * Checks `YYYY-MM-DD` expiry dates against today in IST. A document valid
 * until 2027-01-10 is still valid on 2027-01-10.
 */
export function compliance(
  expiries: Record<string, string | null | undefined>,
  now = new Date(),
): Compliance {
  const today = istDate(now);
  const soon = istDate(
    new Date(now.getTime() + EXPIRY_WARNING_DAYS * 86_400_000),
  );
  const expired: string[] = [];
  const expiringSoon: string[] = [];
  for (const [name, date] of Object.entries(expiries)) {
    if (!date) continue;
    if (date < today) expired.push(name);
    else if (date <= soon) expiringSoon.push(name);
  }
  return { ok: expired.length === 0, expired, expiringSoon };
}
