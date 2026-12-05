import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';

/** tools/test-checkout.html at the project root (from src/dev and dist/dev). */
export const TEST_CHECKOUT_FILE = join(
  import.meta.dirname,
  '..',
  '..',
  'tools',
  'test-checkout.html',
);

/**
 * Serves the test checkout page (GET only, never cached). Mounted at
 * /test-checkout only when TEST_CHECKOUT_ENABLED=true: it is a testing aid for
 * the booking and Razorpay test-mode flow, not part of the product.
 */
export function testCheckoutHandler(file = TEST_CHECKOUT_FILE) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || (req.path !== '/' && req.path !== '')) {
      return next();
    }
    if (!existsSync(file)) {
      res.status(404).send('Test checkout page not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.sendFile(file);
  };
}
