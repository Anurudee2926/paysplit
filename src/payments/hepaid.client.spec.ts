import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { HePaidClient, HePaidError } from './hepaid.client';

const SECRET = 'whsec_test_secret';
const client = (env: Record<string, string> = {}) =>
  new HePaidClient({
    get: (k: string) => ({ HEPAID_SECRET_KEY: 'hp_test_sk_x', HEPAID_WEBHOOK_SECRET: SECRET, ...env })[k],
  } as unknown as ConfigService);

const sign = (body: string, t: number, secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

describe('HePaidClient webhook signatures', () => {
  const body = '{"id":"evt_1","type":"ping"}';
  const now = Date.now();
  const t = Math.floor(now / 1000);

  it('accepts a correct signature over the raw body', () => {
    expect(client().verifyWebhookSignature(Buffer.from(body), sign(body, t), now)).toBe(true);
  });
  it('rejects a wrong secret, a tampered body, and a missing header', () => {
    expect(client().verifyWebhookSignature(Buffer.from(body), sign(body, t, 'whsec_other'), now)).toBe(false);
    expect(client().verifyWebhookSignature(Buffer.from(body + ' '), sign(body, t), now)).toBe(false);
    expect(client().verifyWebhookSignature(Buffer.from(body), undefined, now)).toBe(false);
  });
  it('rejects replays older than 5 minutes', () => {
    expect(client().verifyWebhookSignature(Buffer.from(body), sign(body, t - 301), now)).toBe(false);
  });
  it('rejects everything when no webhook secret is configured', () => {
    expect(client({ HEPAID_WEBHOOK_SECRET: '' }).verifyWebhookSignature(Buffer.from(body), sign(body, t), now)).toBe(
      false,
    );
  });
});

describe('HePaidClient requests', () => {
  let fetchMock: jest.SpyInstance;
  afterEach(() => fetchMock.mockRestore());

  it('sends the bearer key and Idempotency-Key, and unwraps the envelope', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { id: 't1', reference: 'r1', status: 'Pending' }, error: null }),
    } as never);
    const out = await client().createTransfer(
      {
        reference: 'r1',
        amount: 100,
        narration: 'n',
        recipient: { bankCode: '058', accountNumber: '0123456789', accountName: 'A' },
      },
      'r1',
    );
    expect(out.reference).toBe('r1');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer hp_test_sk_x');
    expect(init.headers['Idempotency-Key']).toBe('r1');
  });

  it('marks 4xx as final and 5xx / network errors as retryable', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ success: false, data: null, error: { code: 'insufficient_balance', message: 'no' } }),
    } as never);
    await expect(client().getBalances()).rejects.toMatchObject({ code: 'insufficient_balance', retryable: false });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => null } as never);
    await expect(client().getBalances()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(client().getBalances()).rejects.toBeInstanceOf(HePaidError);
  });

  it('refuses to call the provider without a key', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(client({ HEPAID_SECRET_KEY: '' }).getBalances()).rejects.toMatchObject({ code: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
