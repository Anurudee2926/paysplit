import { planSplit, SplitRule } from './split-engine';

const d = (n: number) => new Date(2026, 0, n);
const rule = (id: string, type: 'FIXED' | 'PERCENTAGE', value: bigint, priority: number, day = 1): SplitRule => ({
  id,
  type,
  value,
  priority,
  createdAt: d(day),
});

describe('planSplit', () => {
  it('splits the 600,000 example: 10%, 100k, 50k, 200k -> 190k remains', () => {
    const plan = planSplit(600000n, [
      rule('pct', 'PERCENTAGE', 1000n, 1),
      rule('mum', 'FIXED', 100000n, 2),
      rule('bro', 'FIXED', 50000n, 3),
      rule('save', 'FIXED', 200000n, 4),
    ]);
    expect(plan.items.map((i) => i.allocated)).toEqual([60000n, 100000n, 50000n, 200000n]);
    expect(plan.totalAllocated).toBe(410000n);
    expect(plan.remaining).toBe(190000n);
    expect(plan.status).toBe('SUCCESSFUL');
  });

  it('computes percentages from the ORIGINAL salary, not the remainder', () => {
    const plan = planSplit(600000n, [rule('fixed', 'FIXED', 100000n, 1), rule('pct', 'PERCENTAGE', 1000n, 2)]);
    expect(plan.items[1].requested).toBe(60000n); // 10% of 600,000, not of 500,000
    expect(plan.remaining).toBe(440000n);
  });

  it('skips a rule it cannot fully fund and keeps evaluating the rest', () => {
    const plan = planSplit(300000n, [
      rule('a', 'FIXED', 200000n, 1),
      rule('b', 'FIXED', 150000n, 2),
      rule('c', 'FIXED', 100000n, 3),
    ]);
    expect(plan.items.map((i) => i.status)).toEqual(['ALLOCATED', 'SKIPPED_INSUFFICIENT_FUNDS', 'ALLOCATED']);
    expect(plan.items[1].availableBefore).toBe(100000n);
    expect(plan.remaining).toBe(0n);
    expect(plan.status).toBe('PARTIALLY_COMPLETED');
  });

  it('reports FAILED when nothing can be allocated and never goes negative', () => {
    const plan = planSplit(1000n, [rule('a', 'FIXED', 5000n, 1)]);
    expect(plan.status).toBe('FAILED');
    expect(plan.remaining).toBe(1000n);
  });

  it('rounds percentages down so allocations never exceed the salary', () => {
    const plan = planSplit(1000n, [
      rule('a', 'PERCENTAGE', 3333n, 1),
      rule('b', 'PERCENTAGE', 3333n, 2),
      rule('c', 'PERCENTAGE', 3334n, 3),
    ]);
    expect(plan.items.map((i) => i.allocated)).toEqual([333n, 333n, 333n]);
    expect(plan.totalAllocated + plan.remaining).toBe(1000n);
  });

  it('breaks priority ties by creation time, deterministically', () => {
    const plan = planSplit(1000n, [
      rule('late', 'FIXED', 400n, 1, 5),
      rule('early', 'FIXED', 400n, 1, 2),
      rule('third', 'FIXED', 400n, 2, 1),
    ]);
    expect(plan.items.map((i) => i.ruleId)).toEqual(['early', 'late', 'third']);
    expect(plan.items[2].status).toBe('SKIPPED_INSUFFICIENT_FUNDS');
  });

  it('skips a percentage that rounds to zero', () => {
    const plan = planSplit(5n, [rule('tiny', 'PERCENTAGE', 1n, 1)]);
    expect(plan.items[0].status).toBe('SKIPPED_ZERO_AMOUNT');
  });

  it('handles no rules and rejects invalid input', () => {
    expect(planSplit(1000n, []).status).toBe('NO_ACTIVE_RULES');
    expect(() => planSplit(0n, [])).toThrow(RangeError);
    expect(() => planSplit(1000n, [rule('x', 'PERCENTAGE', 10001n, 1)])).toThrow('exceeds 100%');
    expect(() => planSplit(1000n, [rule('x', 'FIXED', 0n, 1)])).toThrow('non-positive');
  });

  it('skips amounts below the provider minimum', () => {
    const plan = planSplit(10_000n, [rule('tiny', 'FIXED', 50n, 1), rule('ok', 'FIXED', 100n, 2)], {
      minPerItem: 100n,
    });
    expect(plan.items.map((i) => i.status)).toEqual(['SKIPPED_BELOW_MINIMUM', 'ALLOCATED']);
    expect(plan.remaining).toBe(9_900n);
  });

  it('applies per-transfer and daily outflow limits to bank transfers only', () => {
    const out = (id: string, v: bigint, p: number) => ({ ...rule(id, 'FIXED', v, p), isOutflow: true });
    const plan = planSplit(
      1_000_000n,
      [out('big', 600_000n, 1), out('mum', 300_000n, 2), out('bro', 200_000n, 3), rule('save', 'FIXED', 400_000n, 4)],
      { maxPerOutflow: 500_000n, outflowBudget: 400_000n },
    );
    expect(plan.items.map((i) => i.status)).toEqual(['SKIPPED_LIMIT', 'ALLOCATED', 'SKIPPED_LIMIT', 'ALLOCATED']);
    expect(plan.totalAllocated).toBe(700_000n); // savings are not limited
    expect(plan.totalAllocated + plan.remaining).toBe(1_000_000n);
  });

  it('never allocates more than the salary across many random rule sets (invariant)', () => {
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let run = 0; run < 500; run++) {
      const salary = BigInt(1 + rand(10_000_000));
      const rules = Array.from({ length: rand(8) }, (_, i) =>
        rand(2)
          ? rule(`p${i}`, 'PERCENTAGE', BigInt(1 + rand(10_000)), 1 + rand(10))
          : rule(`f${i}`, 'FIXED', BigInt(1 + rand(5_000_000)), 1 + rand(10)),
      );
      const plan = planSplit(salary, rules, { minPerItem: 100n });
      expect(plan.totalAllocated + plan.remaining).toBe(salary);
      expect(plan.remaining >= 0n).toBe(true);
      expect(plan.items.reduce((s, i) => s + i.allocated, 0n)).toBe(plan.totalAllocated);
    }
  });
});
