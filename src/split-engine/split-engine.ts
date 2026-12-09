/**
 * Pure split logic (no database, no HTTP) so it can be tested exhaustively.
 * All amounts are whole kobo as bigint. Percentages are basis points (1000 = 10%).
 */
export type SplitRuleType = 'FIXED' | 'PERCENTAGE';

export interface SplitRule {
  id: string;
  type: SplitRuleType;
  value: bigint;
  priority: number; // 1 = highest
  createdAt: Date;
}

export type SplitItemStatus =
  | 'ALLOCATED'
  | 'SKIPPED_INSUFFICIENT_FUNDS'
  | 'SKIPPED_ZERO_AMOUNT';

export interface SplitItem {
  ruleId: string;
  requested: bigint;
  allocated: bigint;
  availableBefore: bigint;
  status: SplitItemStatus;
}

export type SplitStatus =
  | 'SUCCESSFUL'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'NO_ACTIVE_RULES';

export interface SplitPlan {
  salary: bigint;
  items: SplitItem[];
  totalAllocated: bigint;
  remaining: bigint;
  status: SplitStatus;
}

export function planSplit(salary: bigint, rules: SplitRule[]): SplitPlan {
  if (typeof salary !== 'bigint' || salary <= 0n) {
    throw new RangeError('Salary must be a positive amount of kobo.');
  }

  // Priority 1 first; equal priority -> earlier-created rule first; id keeps it deterministic.
  const ordered = [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );

  let remaining = salary;
  const items: SplitItem[] = [];

  for (const rule of ordered) {
    if (rule.value <= 0n) throw new RangeError(`Rule ${rule.id} has a non-positive value.`);
    if (rule.type === 'PERCENTAGE' && rule.value > 10000n) {
      throw new RangeError(`Rule ${rule.id} exceeds 100%.`);
    }

    // Percentages always use the ORIGINAL salary, rounded DOWN, so rounding can never over-allocate.
    const requested =
      rule.type === 'FIXED' ? rule.value : (salary * rule.value) / 10000n;

    let status: SplitItemStatus;
    let allocated = 0n;
    if (requested === 0n) {
      status = 'SKIPPED_ZERO_AMOUNT';
    } else if (requested > remaining) {
      status = 'SKIPPED_INSUFFICIENT_FUNDS'; // never partially paid; keep evaluating later rules
    } else {
      status = 'ALLOCATED';
      allocated = requested;
    }

    items.push({ ruleId: rule.id, requested, allocated, availableBefore: remaining, status });
    remaining -= allocated;
  }

  const totalAllocated = salary - remaining;
  const allocatedCount = items.filter((i) => i.status === 'ALLOCATED').length;
  const status: SplitStatus =
    items.length === 0
      ? 'NO_ACTIVE_RULES'
      : allocatedCount === items.length
        ? 'SUCCESSFUL'
        : allocatedCount === 0
          ? 'FAILED'
          : 'PARTIALLY_COMPLETED';

  return { salary, items, totalAllocated, remaining, status };
}
