import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Session tokens returned to our clients (camelCase, no provider internals). */
export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  expiresAt?: number;
  tokenType: string;
  user: { id: string; email?: string };
}

interface GoTrueSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at?: number;
  token_type: string;
  user: { id: string; email?: string };
}

/**
 * Talks to Supabase Auth (GoTrue REST API). Supabase stores the passwords,
 * issues signed tokens, sends confirmation / password-reset emails and
 * manages sessions — PaySplit never sees or stores a password hash.
 * Uses the project's public "anon" key (SUPABASE_ANON_KEY), which is safe for
 * these public auth endpoints.
 */
@Injectable()
export class SupabaseAuthClient {
  private readonly baseUrl?: string;
  private readonly anonKey?: string;

  constructor(config: ConfigService) {
    const url = config.get<string>('SUPABASE_URL');
    this.baseUrl = url ? `${url.replace(/\/+$/, '')}/auth/v1` : undefined;
    this.anonKey = config.get<string>('SUPABASE_ANON_KEY');
  }

  async signUp(input: { email: string; password: string; firstName: string; lastName: string; redirectTo?: string }) {
    const qs = input.redirectTo ? `?redirect_to=${encodeURIComponent(input.redirectTo)}` : '';
    const body = await this.call<GoTrueSession & { id?: string; email?: string }>('POST', `/signup${qs}`, {
      email: input.email,
      password: input.password,
      data: { first_name: input.firstName, last_name: input.lastName },
    });
    // With email confirmation ON, Supabase returns the user but no session yet.
    if (body.access_token) return { user: body.user, session: this.toSession(body) };
    return { user: { id: body.id ?? body.user?.id, email: body.email ?? input.email }, session: null };
  }

  async signIn(email: string, password: string): Promise<AuthSession> {
    return this.toSession(await this.call<GoTrueSession>('POST', '/token?grant_type=password', { email, password }));
  }

  async refresh(refreshToken: string): Promise<AuthSession> {
    return this.toSession(
      await this.call<GoTrueSession>('POST', '/token?grant_type=refresh_token', { refresh_token: refreshToken }),
    );
  }

  async signOut(accessToken: string, scope: 'local' | 'global' = 'local') {
    await this.call('POST', `/logout?scope=${scope}`, undefined, accessToken);
  }

  /** Sends the password-reset email (with a link and a 6-digit code). */
  async requestPasswordReset(email: string, redirectTo?: string) {
    const qs = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
    await this.call('POST', `/recover${qs}`, { email });
  }

  /** Exchanges the 6-digit recovery code from the email for a short session. */
  async verifyRecoveryCode(email: string, token: string): Promise<AuthSession> {
    return this.toSession(await this.call<GoTrueSession>('POST', '/verify', { type: 'recovery', email, token }));
  }

  async updatePassword(accessToken: string, password: string) {
    await this.call('PUT', '/user', { password }, accessToken);
  }

  private toSession(s: GoTrueSession): AuthSession {
    return {
      accessToken: s.access_token,
      refreshToken: s.refresh_token,
      expiresIn: s.expires_in,
      expiresAt: s.expires_at,
      tokenType: s.token_type,
      user: { id: s.user?.id, email: s.user?.email },
    };
  }

  private async call<T = unknown>(method: string, path: string, body?: unknown, bearer?: string): Promise<T> {
    if (!this.baseUrl || !this.anonKey) {
      throw new ServiceUnavailableException('Sign-in provider is not configured (SUPABASE_URL / SUPABASE_ANON_KEY).');
    }
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          apikey: this.anonKey,
          Authorization: `Bearer ${bearer ?? this.anonKey}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ServiceUnavailableException('Sign-in provider could not be reached.');
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok) return json as T;

    const message: string =
      json.msg ?? json.error_description ?? json.message ?? json.error ?? 'Authentication request failed.';
    const code: string | undefined = json.error_code ?? json.code;
    if (res.status === 429)
      throw new HttpException('Too many attempts. Please wait and try again.', HttpStatus.TOO_MANY_REQUESTS);
    if (code === 'invalid_credentials' || (res.status === 400 && /invalid login/i.test(message))) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (res.status === 401 || res.status === 403) throw new UnauthorizedException(message);
    if (res.status >= 500) throw new ServiceUnavailableException('Sign-in provider error. Please try again.');
    throw new BadRequestException(message);
  }
}
