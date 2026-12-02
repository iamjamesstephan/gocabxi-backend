import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { maskMobile } from '../users/contact.js';

/**
 * The DLT-registered OTP template. The text sent must match it exactly
 * (spacing and punctuation included), with `{#var#}` replaced by the code.
 */
export const DEFAULT_OTP_TEMPLATE =
  'Your login OTP is {#var#} to login into our website/app Gocabxi . Regards, Gocabxi Taxi Service';

const SMS_GATEWAY_HUB_URL = 'https://www.smsgatewayhub.com/api/mt/SendSMS';

export class SmsNotConfiguredError extends Error {
  constructor() {
    super('SMS is not configured');
  }
}

export class SmsSendError extends Error {}

/**
 * Sends transactional SMS through SMS Gateway Hub (DLT route).
 *
 * SMS_PROVIDER=log writes the message to the server log instead (local
 * development only: anyone who can read the log can sign in). Without
 * SMS_API_KEY and without SMS_PROVIDER=log, sending fails with
 * SmsNotConfiguredError rather than silently logging codes in production.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger('Sms');

  constructor(private readonly config: ConfigService) {}

  /** Sends the DLT OTP template with `code` to an E.164 mobile number. */
  async sendOtp(mobile: string, code: string): Promise<void> {
    const template =
      this.config.get<string>('SMS_OTP_TEMPLATE') || DEFAULT_OTP_TEMPLATE;
    const text = template.replace('{#var#}', code);

    if (this.config.get<string>('SMS_PROVIDER') === 'log') {
      this.logger.warn(`[SMS_PROVIDER=log] To ${mobile}: ${text}`);
      return;
    }

    const apiKey = this.config.get<string>('SMS_API_KEY');
    const senderId = this.config.get<string>('SMS_SENDER_ID');
    const entityId = this.config.get<string>('SMS_ENTITY_ID');
    const templateId = this.config.get<string>('SMS_OTP_TEMPLATE_ID');
    if (!apiKey || !senderId || !entityId || !templateId) {
      this.logger.error(
        'SMS is not configured: set SMS_API_KEY, SMS_SENDER_ID, SMS_ENTITY_ID and SMS_OTP_TEMPLATE_ID',
      );
      throw new SmsNotConfiguredError();
    }

    const params = new URLSearchParams({
      APIKey: apiKey,
      senderid: senderId,
      channel: '2', // transactional
      DCS: '0',
      flashsms: '0',
      number: mobile.replace(/^\+/, ''), // 91XXXXXXXXXX
      text,
      route: '1',
      EntityId: entityId,
      dlttemplateid: templateId,
    });

    let body: { ErrorCode?: string; ErrorMessage?: string; JobId?: string };
    try {
      // The URL carries the API key: never log it.
      const res = await fetch(`${SMS_GATEWAY_HUB_URL}?${params}`, {
        signal: AbortSignal.timeout(10_000),
      });
      body = (await res.json()) as typeof body;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`SMS to ${maskMobile(mobile)} failed: ${reason}`);
      throw new SmsSendError(reason);
    }

    if (body.ErrorCode !== '000') {
      this.logger.error(
        `SMS to ${maskMobile(mobile)} rejected: ${body.ErrorCode} ${body.ErrorMessage ?? ''}`,
      );
      throw new SmsSendError(`${body.ErrorCode} ${body.ErrorMessage ?? ''}`);
    }
    this.logger.log(
      `OTP sent to ${maskMobile(mobile)} (job ${body.JobId ?? '?'})`,
    );
  }
}
