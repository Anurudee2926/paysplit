import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PremblyClient, toPercent } from './prembly.client';

const client = (env: Record<string, string> = {}) =>
  new PremblyClient({
    get: (k: string) => ({ PREMBLY_APP_ID: 'app_1', PREMBLY_API_KEY: 'key_1', ...env })[k],
  } as unknown as ConfigService);

const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

describe('PremblyClient', () => {
  let fetchMock: jest.SpyInstance;
  afterEach(() => fetchMock?.mockRestore());

  it('sends app-id and x-api-key, and passes a confident liveness check', async () => {
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        reply(200, { status: true, response_code: '00', confidence: 0.9999, verification: { status: 'VERIFIED' } }),
      );
    const result = await client().checkLiveness('AAAA');
    expect(result.passed).toBe(true);
    expect(result.probability).toBeCloseTo(99.99);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.prembly.com/identitypass/verification/biometrics/face/liveliness_check');
    expect(init.headers['x-api-key']).toBe('key_1');
    expect(init.headers['app-id']).toBe('app_1');
  });

  it('fails liveness when confidence is low', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200, { status: true, confidence: 0.12 }));
    expect((await client().checkLiveness('AAAA')).passed).toBe(false);
  });

  it('does NOT treat a found ID with a mismatched face as a match (top-level status is true!)', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply(200, {
        status: true,
        response_code: '00',
        data: { firstName: 'test', face_data: { status: false, message: 'Face does not match', confidence: 0.0 } },
      }),
    );
    const result = await client().verifySelfie('BVN', '54651333604', 'AAAA');
    expect(result.match).toBe(false);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.prembly.com/identitypass/verification/bvn_w_face');
  });

  it('matches a NIN when face_data passes the threshold', async () => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply(200, {
        status: true,
        nin_data: { firstname: 'ADA', surname: 'OBI' },
        face_data: { status: true, message: 'Face Match', confidence: 96.4 },
      }),
    );
    const result = await client().verifySelfie('NIN', '12345678909', 'AAAA');
    expect(result).toEqual({ match: true, confidence: 96.4, firstName: 'ADA', lastName: 'OBI' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      number: '12345678909',
      image: 'AAAA',
      face_confidence_threshold: 80,
    });
  });

  it('maps provider answers to the right errors', async () => {
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(200, { status: false, detail: 'NIN not found' }));
    await expect(client().verifySelfie('NIN', '1', 'A')).rejects.toBeInstanceOf(BadRequestException);
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    await expect(client().checkLiveness('A')).rejects.toBeInstanceOf(BadGatewayException);
    fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(client().checkLiveness('A')).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('normalises confidence to 0-100', () => {
    expect(toPercent(0.95)).toBe(95);
    expect(toPercent('88.5')).toBe(88.5);
    expect(toPercent(undefined)).toBe(0);
  });
});
