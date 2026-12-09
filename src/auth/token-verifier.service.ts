import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TokenClaims {
  sub: string;
  email?: string;
  user_metadata?: { first_name?: string; last_name?: string; full_name?: string };
}

/**
 * Verifies HS256 JWTs issued by the identity provider (e.g. Supabase Auth).
 * Sign-up, sign-in, sessions and password reset live at the provider; this API
 * only trusts tokens signed with the shared JWT secret.
 */
@Injectable()
export class TokenVerifierService {
  constructor(private readonly config: ConfigService) {}

  verify(token: string): TokenClaims {
    const secret = this.config.getOrThrow<string>('JWT_SECRET');
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Malformed token.');

    let header: { alg?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Malformed token.');
    }
    if (header.alg !== 'HS256') throw new UnauthorizedException('Unsupported token algorithm.');

    const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
    const provided = Buffer.from(parts[2], 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid token signature.');
    }

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= now) {
      throw new UnauthorizedException('Token expired.');
    }
    if (typeof payload.nbf === 'number' && payload.nbf > now) {
      throw new UnauthorizedException('Token not yet valid.');
    }
    const issuer = this.config.get<string>('JWT_ISSUER');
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
    return payload as unknown as TokenClaims;
  }
}
