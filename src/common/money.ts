/** All money is whole kobo (1 NGN = 100 kobo). Never use floats. */
export type Kobo = number;

export function assertKobo(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid amount in kobo: ${value}`);
  }
}

export function nairaToKobo(naira: number | string): Kobo {
  const str = String(naira).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    throw new Error(`Invalid naira amount: ${str}`);
  }
  const [whole, frac = ''] = str.split('.');
  const kobo = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  assertKobo(kobo);
  return kobo;
}

export function koboToNaira(kobo: Kobo): string {
  assertKobo(kobo);
  const whole = Math.floor(kobo / 100);
  const frac = String(kobo % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/** Percentage of an amount. basisPoints: 10% = 1000. Always rounds DOWN. */
export function percentOf(amount: Kobo, basisPoints: number): Kobo {
  assertKobo(amount);
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > 10000) {
    throw new Error(`Invalid basis points: ${basisPoints}`);
  }
  const product = amount * basisPoints;
  if (!Number.isSafeInteger(product)) {
    throw new Error('Amount too large to calculate safely');
  }
  return Math.floor(product / 10000);
}