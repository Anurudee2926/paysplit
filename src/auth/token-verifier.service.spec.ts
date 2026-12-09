import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { TokenVerifierService } from './token-verifier.service';

const SECRET = 'unit-test-secret';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(payload: object, secret = SECRET, header: object = { alg: 'HS256', typ: 'JWT' }) {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const future = () => Math.floor(Date.now() / 1000) + 3600;

function service(extra: Record<string, string> = {}) {
  const env: Record<string, string> = { JWT_SECRET: SECRET, ...extra };
  const config = {
    getOrThrow: (k: string) => {
      if (!env[k]) throw new Error(`missing ${k}`);
      return env[k];
    },
    get: (k: string) => env[k],
  } as unknown as ConfigService;
  return new TokenVerifierService(config);
}

describe('TokenVerifierService', () => {
  it('accepts a valid token', () => {
    expect(service().verify(sign({ sub: 'u1', exp: future() })).sub).toBe('u1');
  });
  it('rejects a wrong signature', () => {
    expect(() => service().verify(sign({ sub: 'u1', exp: future() }, 'other'))).toThrow(UnauthorizedException);
  });
  it('rejects expired tokens', () => {
    expect(() => service().verify(sign({ sub: 'u1', exp: 1 }))).toThrow('expired');
  });
  it('rejects tokens with no exp', () => {
    expect(() => service().verify(sign({ sub: 'u1' }))).toThrow('expired');
  });
  it('rejects alg=none and other algorithms', () => {
    const none = `${b64({ alg: 'none' })}.${b64({ sub: 'u1', exp: future() })}.`;
    expect(() => service().verify(none)).toThrow(UnauthorizedException);
    expect(() => service().verify(sign({ sub: 'u1', exp: future() }, SECRET, { alg: 'HS512' }))).toThrow('algorithm');
  });
  it('rejects malformed tokens and missing subject', () => {
    expect(() => service().verify('abc')).toThrow('Malformed');
    expect(() => service().verify(sign({ exp: future() }))).toThrow('subject');
  });
  it('enforces issuer and audience when configured', () => {
    const s = service({ JWT_ISSUER: 'idp', JWT_AUDIENCE: 'authenticated' });
    expect(s.verify(sign({ sub: 'u', exp: future(), iss: 'idp', aud: 'authenticated' })).sub).toBe('u');
    expect(() => s.verify(sign({ sub: 'u', exp: future(), iss: 'evil', aud: 'authenticated' }))).toThrow('issuer');
    expect(() => s.verify(sign({ sub: 'u', exp: future(), iss: 'idp', aud: 'other' }))).toThrow('audience');
  });
});
