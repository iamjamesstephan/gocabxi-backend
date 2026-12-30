import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * A field people never see (the website hides it with CSS) and bots fill in.
 * A submission with it set is answered as if accepted, and dropped.
 */
export const HONEYPOT = 'faxNumber';

/** At most this many submissions of one form per email a day. */
export const DAILY_PER_EMAIL = 5;

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Cloudflare Turnstile, the website's "I'm not a robot" check. On when
 * TURNSTILE_SECRET_KEY is set: then every form needs a valid `turnstileToken`.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger('Turnstile');

  /** Replaced in tests. */
  fetcher: typeof fetch = (...args) => globalThis.fetch(...args);

  constructor(private readonly config: ConfigService) {}

  get enabled() {
    return !!this.secret();
  }

  async check(token: string | undefined, ip: string | undefined) {
    const secret = this.secret();
    if (!secret) return;
    if (!token)
      throw new BadRequestException('Please complete the security check');
    let ok = false;
    try {
      const body = new URLSearchParams({ secret, response: token });
      if (ip) body.set('remoteip', ip);
      const res = await this.fetcher(VERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(8_000),
      });
      ok = ((await res.json()) as { success?: boolean }).success === true;
    } catch (error) {
      this.logger.error(
        `Turnstile check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        'The security check is not responding. Try again shortly.',
      );
    }
    if (!ok)
      throw new BadRequestException('Please complete the security check');
  }

  private secret() {
    return this.config.get<string>('TURNSTILE_SECRET_KEY')?.trim() || '';
  }
}
