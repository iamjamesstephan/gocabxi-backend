import type { Request } from 'express';

/**
 * The caller's IP and user agent, for the audit log and sign-in throttling.
 * Production traffic arrives through Cloudflare and nginx, so the client IP is
 * taken from `CF-Connecting-IP`, then the first `X-Forwarded-For` entry.
 * These headers can be forged by a client that reaches the server directly,
 * so treat the IP as informative, not as proof.
 */
export function clientInfo(req: Request): { ip?: string; userAgent?: string } {
  const header = (name: string) => {
    const value = req.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const ip =
    header('cf-connecting-ip')?.trim() ||
    header('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.ip ||
    undefined;
  return { ip: ip?.slice(0, 45), userAgent: header('user-agent') };
}
