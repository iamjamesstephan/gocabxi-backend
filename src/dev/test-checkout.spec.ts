import express from 'express';
import request from 'supertest';
import { TEST_CHECKOUT_FILE, testCheckoutHandler } from './test-checkout.js';

describe('test checkout page', () => {
  const app = express();
  app.use('/test-checkout', testCheckoutHandler());
  app.use((_req, res) => {
    res.status(404).send('not here');
  });

  it('serves the page, uncached and not indexed', async () => {
    const res = await request(app).get('/test-checkout').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.text).toContain('checkout.razorpay.com/v1/checkout.js');
    expect(res.text).toContain("location.origin + '/api/v1'");
  });

  it('serves nothing else under the path', async () => {
    await request(app).post('/test-checkout').expect(404);
    await request(app).get('/test-checkout/other').expect(404);
  });

  it('resolves the page file from the project root', () => {
    expect(TEST_CHECKOUT_FILE.replace(/\\/g, '/')).toMatch(
      /\/tools\/test-checkout\.html$/,
    );
  });

  it('answers 404 if the file is missing', async () => {
    const other = express();
    other.use('/x', testCheckoutHandler('/no/such/file.html'));
    await request(other).get('/x').expect(404);
  });
});
