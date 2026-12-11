import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Personal-data helpers. Raw BVN/NIN numbers are never written to the
 * database or logs: we keep a masked copy (for display) and a keyed hash
 * (to check "same number?" later).
 */

/** "12345678901" -> "123*****901" */
export function maskIdentifier(value: string): string {
  if (value.length <= 6) return '*'.repeat(value.length);
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 6)}${value.slice(-3)}`;
}

/** "0123456789" -> "******6789" (bank account numbers on receipts). */
export function maskAccountNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  return `${'*'.repeat(Math.max(0, value.length - 4))}${value.slice(-4)}`;
}

/** "ada.obi@example.com" -> "a***@example.com" (for audit logs). */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 1)}***@${domain}`;
}

/** Keyed hash (HMAC-SHA256). Without the secret, the hash cannot be brute-forced. */
export function hashIdentifier(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

/** Constant-time string comparison (prevents timing attacks). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
