import type { ConfigService } from '@nestjs/config';
import {
  DEFAULT_OTP_TEMPLATE,
  SmsNotConfiguredError,
  SmsSendError,
  SmsService,
} from './sms.service.js';

const config = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

const configured = {
  SMS_API_KEY: 'test-key',
  SMS_SENDER_ID: 'Gocabx',
  SMS_ENTITY_ID: '1701000000000000000',
  SMS_OTP_TEMPLATE_ID: '1707000000000000000',
};

describe('SmsService', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('calls SMS Gateway Hub with the DLT fields and the exact template text', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ ErrorCode: '000', ErrorMessage: 'Done', JobId: '1' }),
      ),
    );
    await new SmsService(config(configured)).sendOtp('+919876543210', '482913');

    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe(
      'https://www.smsgatewayhub.com/api/mt/SendSMS',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      APIKey: 'test-key',
      senderid: 'Gocabx',
      channel: '2',
      DCS: '0',
      flashsms: '0',
      number: '919876543210',
      text: DEFAULT_OTP_TEMPLATE.replace('{#var#}', '482913'),
      route: '1',
      EntityId: '1701000000000000000',
      dlttemplateid: '1707000000000000000',
    });
    expect(url.searchParams.get('text')).toBe(
      'Your login OTP is 482913 to login into our website/app Gocabxi . Regards, Gocabxi Taxi Service',
    );
  });

  it('fails when the gateway rejects the message', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ ErrorCode: '013', ErrorMessage: 'Invalid template' }),
      ),
    );
    await expect(
      new SmsService(config(configured)).sendOtp('+919876543210', '1'),
    ).rejects.toBeInstanceOf(SmsSendError);
  });

  it('refuses to send when not configured, instead of logging the code', async () => {
    await expect(
      new SmsService(config({})).sendOtp('+919876543210', '1'),
    ).rejects.toBeInstanceOf(SmsNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only logs in SMS_PROVIDER=log mode', async () => {
    await new SmsService(config({ SMS_PROVIDER: 'log' })).sendOtp(
      '+919876543210',
      '1',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
