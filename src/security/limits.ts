import { SkipThrottle, Throttle } from '@nestjs/throttler';

const perMinute = (limit: number) =>
  Throttle({ default: { limit, ttl: 60_000 } });

/** Lower limits per client IP for endpoints worth abusing (SRS SEC-008). */
export const Limits = {
  /** Password sign-in and OTP checks (failed attempts are also counted per account). */
  signIn: () => perMinute(10),
  /** Refreshing tokens. */
  refresh: () => perMinute(30),
  /** Creating or cancelling bookings. */
  booking: () => perMinute(10),
  /** Starting or verifying a payment. */
  payment: () => perMinute(20),
  /** Public website forms (careers, contact, vendor enquiry). */
  form: () => perMinute(5),
  /** Razorpay's webhook and health checks: never limited. */
  none: () => SkipThrottle(),
};
