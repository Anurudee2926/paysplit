import { ConfigService } from '@nestjs/config';
import { MailService, parseAddress } from './mail.service';

const service = (env: Record<string, string>) =>
  new MailService({ get: (k: string) => env[k] } as unknown as ConfigService);

const message = { to: 'ada@example.com', subject: 'Hi', text: 'Hello', html: '<p>Hello</p>' };

describe('MailService', () => {
  let fetchMock: jest.SpyInstance;
  afterEach(() => fetchMock?.mockRestore());

  it('skips sending when email is not configured', async () => {
    expect(await service({}).send(message)).toEqual({ status: 'SKIPPED', reason: 'Email is not configured' });
  });

  it('sends through the ZeptoMail HTTPS API with the SMTP password as token', async () => {
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 201, text: async () => '' } as never);
    const mail = service({
      MAIL_TRANSPORT: 'zeptomail-api',
      SMTP_PASS: 'token-123',
      MAIL_FROM: 'PaySplit <noreply@talentnation.ai>',
    });
    expect(await mail.send(message)).toEqual({ status: 'SENT' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.zeptomail.com/v1.1/email');
    expect(init.headers.Authorization).toBe('Zoho-enczapikey token-123');
    expect(JSON.parse(init.body)).toMatchObject({
      from: { name: 'PaySplit', address: 'noreply@talentnation.ai' },
      to: [{ email_address: { address: 'ada@example.com' } }],
      subject: 'Hi',
    });
  });

  it('reports a provider rejection as FAILED instead of throwing', async () => {
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: false, status: 400, text: async () => 'bad' } as never);
    const mail = service({ MAIL_TRANSPORT: 'zeptomail-api', SMTP_PASS: 't', MAIL_FROM: 'a@b.com' });
    expect(await mail.send(message)).toEqual({ status: 'FAILED', error: 'ZeptoMail 400: bad' });
  });

  it('parses "Name <address>" sender strings', () => {
    expect(parseAddress('PaySplit <noreply@talentnation.ai>')).toEqual({
      name: 'PaySplit',
      address: 'noreply@talentnation.ai',
    });
    expect(parseAddress('noreply@talentnation.ai')).toEqual({ address: 'noreply@talentnation.ai' });
  });
});
