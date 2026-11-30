import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';

/** HS256 needs a secret of at least 32 bytes. */
export const MIN_SECRET_BYTES = 32;

/**
 * The key access tokens are signed with: JWT_SECRET. If it's missing or too
 * short, a random key for this run is used and an error is logged, so the API
 * stays up; every sign-in then ends when the app restarts.
 */
export function accessTokenKey(secret: string | undefined): string {
  if (secret && Buffer.byteLength(secret, 'utf8') >= MIN_SECRET_BYTES) {
    return secret;
  }
  new Logger('Authentication').error(
    secret
      ? `JWT_SECRET is shorter than ${MIN_SECRET_BYTES} bytes.`
      : 'JWT_SECRET is not set.',
    `Using a temporary key: everyone is signed out when the app restarts. Set JWT_SECRET (at least ${MIN_SECRET_BYTES} bytes, e.g. \`openssl rand -base64 48\`).`,
  );
  return randomBytes(48).toString('base64');
}
