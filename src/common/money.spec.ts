import { formatNaira, koboToNaira, nairaToKobo, parseKobo, percentOf } from './money';

describe('money helpers', () => {
  it('converts naira to kobo and back without floats', () => {
    expect(nairaToKobo('600000')).toBe(60_000_000n);
    expect(nairaToKobo('10.5')).toBe(1050n);
    expect(koboToNaira(60_000_000n)).toBe('600000.00');
    expect(koboToNaira(5n)).toBe('0.05');
  });

  it('rejects invalid amounts', () => {
    expect(() => nairaToKobo('-5')).toThrow();
    expect(() => nairaToKobo('1.234')).toThrow();
    expect(() => nairaToKobo('abc')).toThrow();
    expect(() => parseKobo('1.5')).toThrow();
  });

  it('calculates 10% of 600,000 naira', () => {
    expect(percentOf(nairaToKobo('600000'), 1000n)).toBe(nairaToKobo('60000'));
  });

  it('rounds percentages down', () => {
    expect(percentOf(1000n, 3333n)).toBe(333n); // 333.3 -> 333
  });

  it('formats naira for humans', () => {
    expect(formatNaira(60_000_000n)).toBe('₦600,000.00');
    expect(formatNaira(-150n)).toBe('-₦1.50');
  });

  it('handles amounts far beyond Number.MAX_SAFE_INTEGER', () => {
    const huge = 9_000_000_000_000_000_00n;
    expect(percentOf(huge, 5000n)).toBe(4_500_000_000_000_000_00n);
  });
});
