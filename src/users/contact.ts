/** E.164: `+`, country code, subscriber number; 8-15 digits in all. */
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalises a mobile number to E.164, or returns `null` if it isn't one.
 * Spaces, dashes, dots and brackets are ignored; the country code is required.
 */
export function normalizeMobile(input: string): string | null {
  const compact = input.trim().replace(/[\s\-().]/g, '');
  return E164.test(compact) ? compact : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trims and lower-cases an email address, or returns `null` if it isn't one. */
export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return EMAIL.test(email) && email.length <= 255 ? email : null;
}

/** For logs: `+91******3210`. */
export function maskMobile(mobile: string): string {
  return mobile.length <= 7
    ? '****'
    : `${mobile.slice(0, 3)}${'*'.repeat(mobile.length - 7)}${mobile.slice(-4)}`;
}
