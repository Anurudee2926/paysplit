/**
 * Pure split logic (no database, no HTTP) so it can be tested exhaustively.
 * All amounts are whole kobo as bigint. Percentages are basis points (1000 = 10%).
 *
 * Rules of the engine:
 *  1. Rules run in priority order (1 first); ties -> older rule first; then id.
 *  2. Percentages are taken from the ORIGINAL amount, rounded DOWN.
 *  3. A rule is paid in full or skipped — never partially — and later rules
 *     are still tried with what is left.
 *  4. Whatever is not allocated stays in the collection account ("remaining").
 *  => totalAllocated + remaining === amount, always. Nothing is lost or created.
 */
export type SplitRuleType = 'FIXED' | 'PERCENTAGE';

export interface SplitRule {
  id: string;
  type: SplitRuleType;
  value: bigint;
  priority: number; // 1 = highest
  createdAt: Date;
  /** true when this rule sends money OUT to a bank (beneficiary) — subject to outflow limits. */
  isOutflow?: boolean;
}

export type SplitItemStatus =
  'ALLOCATED' | 'SKIPPED_INSUFFICIENT_FUNDS' | 'SKIPPED_ZERO_AMOUNT' | 'SKIPPED_BELOW_MINIMUM' | 'SKIPPED_LIMIT';

export interface SplitItem {
  ruleId: string;
  requested: bigint;
  allocated: bigint;
  availableBefore: bigint;
  status: SplitItemStatus;
}

export type SplitStatus = 'SUCCESSFUL' | 'PARTIALLY_COMPLETED' | 'FAILED' | 'NO_ACTIVE_RULES';

export interface SplitPlan {
  salary: bigint;
  items: SplitItem[];
  totalAllocated: bigint;
  remaining: bigint;
  status: SplitStatus;
}

export interface SplitOptions {
  /** Smallest amount the payment provider accepts per movement (e.g. 100 kobo). */
  minPerItem?: bigint;
  /** Largest single outflow (bank transfer) allowed for this user. */
  maxPerOutflow?: bigint;
  /** How much more may leave by bank transfer today. */
  outflowBudget?: bigint;
}

export function planSplit(salary: bigint, rules: SplitRule[], options: SplitOptions = {}): SplitPlan {
  if (typeof salary !== 'bigint' || salary <= 0n) {
    throw new RangeError('Salary must be a positive amount of kobo.');
  }

  const ordered = [...rules].sort(
    (a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );

  let remaining = salary;
  let outflowBudget = options.outflowBudget;
  const items: SplitItem[] = [];

  for (const rule of ordered) {
    if (rule.value <= 0n) throw new RangeError(`Rule ${rule.id} has a non-positive value.`);
    if (rule.type === 'PERCENTAGE' && rule.value > 10000n) {
      throw new RangeError(`Rule ${rule.id} exceeds 100%.`);
    }

    const requested = rule.type === 'FIXED' ? rule.value : (salary * rule.value) / 10000n;

    let status: SplitItemStatus;
    let allocated = 0n;
    if (requested === 0n) {
      status = 'SKIPPED_ZERO_AMOUNT';
    } else if (options.minPerItem !== undefined && requested < options.minPerItem) {
      status = 'SKIPPED_BELOW_MINIMUM';
    } else if (requested > remaining) {
      status = 'SKIPPED_INSUFFICIENT_FUNDS'; // never partially paid; keep evaluating later rules
    } else if (
      rule.isOutflow &&
      ((options.maxPerOutflow !== undefined && requested > options.maxPerOutflow) ||
        (outflowBudget !== undefined && requested > outflowBudget))
    ) {
      status = 'SKIPPED_LIMIT';
    } else {
      status = 'ALLOCATED';
      allocated = requested;
      if (rule.isOutflow && outflowBudget !== undefined) outflowBudget -= allocated;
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
