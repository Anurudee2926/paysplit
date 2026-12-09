import { serializeBigInt } from './bigint.interceptor';

describe('serializeBigInt', () => {
  it('turns bigint into strings at any depth and keeps dates', () => {
    const when = new Date('2026-01-01');
    const out = serializeBigInt({ a: 1n, list: [{ b: 2n }], when, none: null }) as any;
    expect(out).toEqual({ a: '1', list: [{ b: '2' }], when, none: null });
    expect(() => JSON.stringify(out)).not.toThrow();
  });
});
