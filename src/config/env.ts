/**
 * Environment validation. Runs once at startup (ConfigModule `validate`).
 * The app refuses to start with a missing/invalid required setting, instead
 * of failing later in the middle of moving money.
 *
 * Secrets (API keys, SMTP password, webhook secrets) live ONLY in environment
 * variables — never in code or in git. See .env.example.
 */
export function validateEnv(raw: Record<string, unknown>): Record<string, unknown> {
  const env = { ...raw } as Record<string, string | undefined>;
  const errors: string[] = [];
  const isProd = env.NODE_ENV === 'production';

  if (!env.DATABASE_URL?.startsWith('postgres')) {
    errors.push('DATABASE_URL must be a postgresql:// connection string.');
  }

  // Sign-in: production must verify real provider tokens.
  if (isProd && !env.SUPABASE_URL && !env.JWT_JWKS_URL) {
    errors.push('SUPABASE_URL (or JWT_JWKS_URL) is required in production.');
  }

  if (env.JWT_SECRET && env.JWT_SECRET.length < 16) {
    errors.push('JWT_SECRET must be at least 16 characters if set.');
  }
  if (isProd && env.JWT_SECRET === 'change-me') {
    errors.push('JWT_SECRET is still the example value. Remove it or set a real secret.');
  }

  if (isProd && (!env.PII_HASH_SECRET || env.PII_HASH_SECRET.length < 32)) {
    errors.push('PII_HASH_SECRET (32+ random characters) is required in production.');
  }

  if (env.HEPAID_SECRET_KEY && !/^hp_(test|live)_sk_/.test(env.HEPAID_SECRET_KEY)) {
    errors.push('HEPAID_SECRET_KEY must look like hp_test_sk_… or hp_live_sk_….');
  }

  if (env.KYC_PROVIDER && !['dojah', 'prembly', 'bytid', 'didit'].includes(env.KYC_PROVIDER)) {
    errors.push('KYC_PROVIDER must be "didit", "dojah", "prembly" or "bytid".');
  }

  if (env.CRON_SECRET && env.CRON_SECRET.length < 24) {
    errors.push('CRON_SECRET must be at least 24 characters if set.');
  }

  if (errors.length) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }
  return env;
}
