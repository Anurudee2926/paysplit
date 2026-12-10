import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHmac,
  createPublicKey,
  KeyObject,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';

export interface TokenClaims {
  sub: string;
  email?: string;
  user_metadata?: { first_name?: string; last_name?: string; full_name?: string };
}

interface Jwk {
  kid?: string;
  kty: string;
  alg?: string;
  [k: string]: unknown;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_REFETCH_COOLDOWN_MS = 30 * 1000;

/**
 * Verifies tokens issued by the identity provider (Supabase Auth).
 *  - ES256 / RS256: checked against the project's public keys (JWKS). This is the
 *    default for new Supabase projects, so no secret is needed in this API.
 *  - HS256: checked against JWT_SECRET (legacy Supabase projects, local dev tokens).
 * Sign-up, sign-in, sessions and password reset all live at the provider.
 */
@Injectable()
export class TokenVerifierService {
  private readonly logger = new Logger(TokenVerifierService.name);
  private keys = new Map<string, KeyObject>();
  private keysFetchedAt = 0;
  private lastRefetchAttempt = 0;

  constructor(private readonly config: ConfigService) {}

  async verify(token: string): Promise<TokenClaims> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Malformed token.');

    let header: { alg?: string; kid?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Malformed token.');
    }

    const signingInput = `${parts[0]}.${parts[1]}`;
    const signature = Buffer.from(parts[2], 'base64url');

    switch (header.alg) {
      case 'HS256':
        this.verifyHmac(signingInput, signature);
        break;
      case 'ES256':
      case 'RS256':
        await this.verifyAsymmetric(header.alg, header.kid, signingInput, signature);
        break;
      default:
        throw new UnauthorizedException('Unsupported token algorithm.');
    }

    this.checkClaims(payload);
    return payload as unknown as TokenClaims;
  }

  private verifyHmac(signingInput: string, signature: Buffer) {
    const secret = this.config.get<string>('JWT_SECRET');
    if (!secret) throw new UnauthorizedException('Unsupported token algorithm.');
    const expected = createHmac('sha256', secret).update(signingInput).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw new UnauthorizedException('Invalid token signature.');
    }
  }

  private async verifyAsymmetric(
    alg: 'ES256' | 'RS256',
    kid: string | undefined,
    signingInput: string,
    signature: Buffer,
  ) {
    if (!kid) throw new UnauthorizedException('Token has no key id.');
    const key = await this.getKey(kid, alg);
    if (!key) throw new UnauthorizedException('Unknown signing key.');

    const data = Buffer.from(signingInput);
    const ok =
      alg === 'ES256'
        ? cryptoVerify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature)
        : cryptoVerify('sha256', data, key, signature);
    if (!ok) throw new UnauthorizedException('Invalid token signature.');
  }

  private checkClaims(payload: Record<string, unknown>) {
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= now) {
      throw new UnauthorizedException('Token expired.');
    }
    if (typeof payload.nbf === 'number' && payload.nbf > now) {
      throw new UnauthorizedException('Token not yet valid.');
    }
    const issuer = this.expectedIssuer();
    if (issuer && payload.iss !== issuer) throw new UnauthorizedException('Invalid token issuer.');
    const audience = this.config.get<string>('JWT_AUDIENCE');
    if (audience) {
      const aud = payload.aud;
      const ok = Array.isArray(aud) ? aud.includes(audience) : aud === audience;
      if (!ok) throw new UnauthorizedException('Invalid token audience.');
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new UnauthorizedException('Token has no subject.');
    }
  }

  private expectedIssuer(): string | undefined {
    const explicit = this.config.get<string>('JWT_ISSUER');
    if (explicit) return explicit;
    const base = this.config.get<string>('SUPABASE_URL');
    return base ? `${base.replace(/\/+$/, '')}/auth/v1` : undefined;
  }

  private jwksUrl(): string {
    const explicit = this.config.get<string>('JWT_JWKS_URL');
    if (explicit) return explicit;
    const base = this.config.get<string>('SUPABASE_URL');
    if (!base) {
      throw new UnauthorizedException('Asymmetric tokens are not enabled on this server.');
    }
    return `${base.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`;
  }

  private async getKey(kid: string, alg: string): Promise<KeyObject | undefined> {
    const fresh = Date.now() - this.keysFetchedAt < JWKS_TTL_MS;
    if (fresh && this.keys.has(kid)) return this.keys.get(kid);

    // Unknown kid or stale cache: refresh, but never more than once per cooldown.
    if (Date.now() - this.lastRefetchAttempt >= JWKS_REFETCH_COOLDOWN_MS || !this.keys.size) {
      await this.refreshKeys(alg);
    }
    return this.keys.get(kid);
  }

  private async refreshKeys(alg: string) {
    this.lastRefetchAttempt = Date.now();
    try {
      const res = await fetch(this.jwksUrl(), { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`JWKS request failed with ${res.status}`);
      const body = (await res.json()) as { keys?: Jwk[] };
      const next = new Map<string, KeyObject>();
      for (const jwk of body.keys ?? []) {
        if (!jwk.kid || (jwk.kty !== 'EC' && jwk.kty !== 'RSA')) continue;
        if (jwk.alg && jwk.alg !== alg && jwk.alg !== 'ES256' && jwk.alg !== 'RS256') continue;
        next.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      }
      this.keys = next;
      this.keysFetchedAt = Date.now();
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.error(`Could not load signing keys: ${(err as Error).message}`);
      // Keep any previously cached keys; this token is rejected if its key is unknown.
    }
  }
}
