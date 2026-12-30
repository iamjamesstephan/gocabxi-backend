import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { TurnstileService } from './spam-guard.js';

const config = (secret?: string) =>
  ({ get: () => secret }) as unknown as ConfigService;
const reply = (success: boolean) =>
  (async () =>
    new Response(JSON.stringify({ success }))) as unknown as typeof fetch;

const withFetch = (t: TurnstileService, f: typeof fetch) => {
  t.fetcher = f;
  return t;
};

describe('TurnstileService', () => {
  it('is off without a secret key', async () => {
    const t = withFetch(new TurnstileService(config()), reply(false));
    expect(t.enabled).toBe(false);
    await expect(t.check(undefined, undefined)).resolves.toBeUndefined();
  });

  it('needs a token Cloudflare accepts', async () => {
    await expect(
      withFetch(new TurnstileService(config('s')), reply(true)).check(
        undefined,
        '1.2.3.4',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      withFetch(new TurnstileService(config('s')), reply(false)).check(
        't',
        '1.2.3.4',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      withFetch(new TurnstileService(config('s')), reply(true)).check(
        't',
        '1.2.3.4',
      ),
    ).resolves.toBeUndefined();
  });

  it('sends the secret, token and IP to Cloudflare', async () => {
    let sent: URLSearchParams | undefined;
    const fetcher = (async (_url: string, init: RequestInit) => {
      sent = init.body as URLSearchParams;
      return new Response('{"success":true}');
    }) as unknown as typeof fetch;
    await withFetch(new TurnstileService(config('s3cret')), fetcher).check(
      'tok',
      '1.2.3.4',
    );
    expect(sent?.toString()).toBe(
      'secret=s3cret&response=tok&remoteip=1.2.3.4',
    );
  });

  it('answers 503 when Cloudflare is unreachable', async () => {
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(
      withFetch(new TurnstileService(config('s')), down).check('t', undefined),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
