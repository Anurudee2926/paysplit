import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, createSign, generateKeyPairSync, KeyObject } from 'node:crypto';
import { TokenVerifierService } from './token-verifier.service';

const SECRET = 'unit-test-secret';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const future = () => Math.floor(Date.now() / 1000) + 3600;

function signHs(payload: object, secret = SECRET, header: object = { alg: 'HS256', typ: 'JWT' }) {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

function service(env: Record<string, string> = { JWT_SECRET: SECRET }) {
  const config = { get: (k: string) => env[k] } as unknown as ConfigService;
  return new TokenVerifierService(config);
}

describe('TokenVerifierService (HS256)', () => {
  it('accepts a valid token', async () => {
    expect((await service().verify(signHs({ sub: 'u1', exp: future() }))).sub).toBe('u1');
  });
  it('rejects a wrong signature', async () => {
    await expect(service().verify(signHs({ sub: 'u1', exp: future() }, 'other'))).rejects.toThrow(
      UnauthorizedException,
    );
  });
  it('rejects expired tokens and tokens with no exp', async () => {
    await expect(service().verify(signHs({ sub: 'u1', exp: 1 }))).rejects.toThrow('expired');
    await expect(service().verify(signHs({ sub: 'u1' }))).rejects.toThrow('expired');
  });
  it('rejects alg=none, unknown algorithms and malformed tokens', async () => {
    const none = `${b64({ alg: 'none' })}.${b64({ sub: 'u1', exp: future() })}.`;
    await expect(service().verify(none)).rejects.toThrow(UnauthorizedException);
    await expect(service().verify(signHs({ sub: 'u1', exp: future() }, SECRET, { alg: 'HS512' }))).rejects.toThrow(
      'algorithm',
    );
    await expect(service().verify('abc')).rejects.toThrow('Malformed');
    await expect(service().verify(signHs({ exp: future() }))).rejects.toThrow('subject');
  });
  it('refuses HS256 tokens when no JWT_SECRET is configured', async () => {
    await expect(service({}).verify(signHs({ sub: 'u', exp: future() }))).rejects.toThrow('algorithm');
  });
  it('enforces issuer and audience when configured', async () => {
    const s = service({ JWT_SECRET: SECRET, JWT_ISSUER: 'idp', JWT_AUDIENCE: 'authenticated' });
    expect((await s.verify(signHs({ sub: 'u', exp: future(), iss: 'idp', aud: 'authenticated' }))).sub).toBe('u');
    await expect(s.verify(signHs({ sub: 'u', exp: future(), iss: 'evil', aud: 'authenticated' }))).rejects.toThrow(
      'issuer',
    );
    await expect(s.verify(signHs({ sub: 'u', exp: future(), iss: 'idp', aud: 'other' }))).rejects.toThrow('audience');
  });
});

describe('TokenVerifierService (asymmetric, Supabase-style JWKS)', () => {
  const SUPABASE = 'https://abc.supabase.co';
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = (pub: KeyObject, kid: string, alg: string) => ({
    ...pub.export({ format: 'jwk' }),
    kid,
    alg,
    use: 'sig',
  });
  let fetchMock: jest.SpyInstance;

  function signEs(payload: object, kid = 'ec-1', priv = ec.privateKey) {
    const body = `${b64({ alg: 'ES256', typ: 'JWT', kid })}.${b64(payload)}`;
    const sig = createSign('sha256').update(body).sign({ key: priv, dsaEncoding: 'ieee-p1363' });
    return `${body}.${sig.toString('base64url')}`;
  }
  function signRs(payload: object, kid = 'rsa-1') {
    const body = `${b64({ alg: 'RS256', typ: 'JWT', kid })}.${b64(payload)}`;
    return `${body}.${createSign('sha256').update(body).sign(rsa.privateKey).toString('base64url')}`;
  }
  const claims = (extra: object = {}) => ({
    sub: 'user-1',
    exp: future(),
    iss: `${SUPABASE}/auth/v1`,
    aud: 'authenticated',
    ...extra,
  });
  const asymService = () => service({ SUPABASE_URL: `${SUPABASE}/`, JWT_AUDIENCE: 'authenticated' });

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation((async () => ({
      ok: true,
      json: async () => ({ keys: [jwk(ec.publicKey, 'ec-1', 'ES256'), jwk(rsa.publicKey, 'rsa-1', 'RS256')] }),
    })) as never);
  });
  afterEach(() => fetchMock.mockRestore());

  it('accepts a valid ES256 token and fetches keys from the project JWKS URL', async () => {
    const s = asymService();
    expect((await s.verify(signEs(claims()))).sub).toBe('user-1');
    expect(fetchMock.mock.calls[0][0]).toBe(`${SUPABASE}/auth/v1/.well-known/jwks.json`);
    await s.verify(signEs(claims())); // cached
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('accepts a valid RS256 token', async () => {
    expect((await asymService().verify(signRs(claims()))).sub).toBe('user-1');
  });
  it('rejects a token signed by a different key, an unknown kid, or a tampered payload', async () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await expect(asymService().verify(signEs(claims(), 'ec-1', other.privateKey))).rejects.toThrow('signature');
    await expect(asymService().verify(signEs(claims(), 'nope'))).rejects.toThrow('Unknown signing key');
    const good = signEs(claims());
    const [h, , s] = good.split('.');
    await expect(asymService().verify(`${h}.${b64(claims({ sub: 'admin' }))}.${s}`)).rejects.toThrow('signature');
  });
  it('rejects wrong issuer, wrong audience and expiry', async () => {
    await expect(asymService().verify(signEs(claims({ iss: 'https://evil/auth/v1' })))).rejects.toThrow('issuer');
    await expect(asymService().verify(signEs(claims({ aud: 'anon' })))).rejects.toThrow('audience');
    await expect(asymService().verify(signEs(claims({ exp: 1 })))).rejects.toThrow('expired');
  });
  it('rejects asymmetric tokens when no JWKS source is configured', async () => {
    await expect(service({ JWT_SECRET: SECRET }).verify(signEs(claims()))).rejects.toThrow(UnauthorizedException);
  });
  it('fails closed (401) when the JWKS endpoint is down', async () => {
    fetchMock.mockImplementation((async () => {
      throw new Error('network down');
    }) as never);
    await expect(asymService().verify(signEs(claims()))).rejects.toThrow('Unknown signing key');
  });
  it('cannot be tricked into HMAC-verifying with the public key (algorithm confusion)', async () => {
    const pubPem = ec.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const forged = signHs(claims({ sub: 'admin' }), pubPem);
    await expect(asymService().verify(forged)).rejects.toThrow('algorithm'); // no JWT_SECRET configured
  });
});
