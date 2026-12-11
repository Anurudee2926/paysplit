/**
 * Money helpers.
 *
 * All money in PaySplit is a whole number of KOBO held in a `bigint`
 * (₦1 = 100 kobo). Floats are never used, because 0.1 + 0.2 !== 0.3 in
 * floating point and money must add up exactly.
 */
export type Kobo = bigint;

/** 10000 basis points = 100%. */
export const BASIS_POINTS_100_PERCENT = 10_000n;

/** Throws unless `value` is a non-negative bigint. */
export function assertKobo(value: bigint): void {
  if (typeof value !== 'bigint' || value < 0n) {
    throw new RangeError(`Invalid amount in kobo: ${String(value)}`);
  }
}

/** "600000" or "10.50" (naira, as text) -> kobo. Rejects more than 2 decimals. */
export function nairaToKobo(naira: string | number): Kobo {
  const str = String(naira).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    throw new RangeError(`Invalid naira amount: ${str}`);
  }
  const [whole, frac = ''] = str.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

/** kobo -> "600000.00" (naira, as text). */
export function koboToNaira(kobo: Kobo): string {
  assertKobo(kobo);
  const whole = kobo / 100n;
  const frac = (kobo % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
}

/** kobo -> "₦600,000.00" for emails and receipts. */
export function formatNaira(kobo: Kobo): string {
  const negative = kobo < 0n;
  const abs = negative ? -kobo : kobo;
  const [whole, frac] = koboToNaira(abs).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}₦${grouped}.${frac}`;
}

/**
 * `basisPoints` of `amount`, always rounded DOWN (1000 bp = 10%).
 * Rounding down means a split can never hand out more than it received;
 * the leftover kobo simply stays in the collection account.
 */
export function percentOf(amount: Kobo, basisPoints: bigint): Kobo {
  assertKobo(amount);
  if (basisPoints < 0n || basisPoints > BASIS_POINTS_100_PERCENT) {
    throw new RangeError(`Invalid basis points: ${basisPoints}`);
  }
  return (amount * basisPoints) / BASIS_POINTS_100_PERCENT;
}

/** Parses a kobo string from user input ("60000000") into a bigint. */
export function parseKobo(value: string): Kobo {
  if (!/^\d{1,18}$/.test(value)) throw new RangeError(`Invalid kobo amount: ${value}`);
  return BigInt(value);
}

export const minBigInt = (a: bigint, b: bigint): bigint => (a < b ? a : b);
