import { koboToNaira, nairaToKobo, percentOf } from './money';

describe('money helpers', () => {
  it('converts naira to kobo and back', () => {
    expect(nairaToKobo('600000')).toBe(60_000_000);
    expect(nairaToKobo('10.5')).toBe(1050);
    expect(koboToNaira(60_000_000)).toBe('600000.00');
  });

  it('rejects invalid amounts', () => {
    expect(() => nairaToKobo('-5')).toThrow();
    expect(() => nairaToKobo('1.234')).toThrow();
    expect(() => nairaToKobo('abc')).toThrow();
  });

  it('calculates 10% of 600,000 naira', () => {
    expect(percentOf(nairaToKobo('600000'), 1000)).toBe(nairaToKobo('60000'));
  });

  it('rounds percentages down', () => {
    expect(percentOf(1000, 3333)).toBe(333); // 333.3 -> 333
  });
});