import { BadRequestException, Injectable } from '@nestjs/common';
import { EntryDirection, LedgerTransactionType, Prisma, TransactionStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Ledger account types. An "account" is (accountType, accountId).
 *  - COLLECTION:<salaryAccountId>  money waiting in the user's collection account
 *  - WALLET:<walletId>             a savings pocket
 *  - BENEFICIARY:<beneficiaryId>   money paid out to that person (running total)
 *  - PROVIDER_CLEARING:hepaid      the other side of every pay-in (money from outside)
 */
export const LedgerAccount = {
  COLLECTION: 'COLLECTION',
  WALLET: 'WALLET',
  BENEFICIARY: 'BENEFICIARY',
  PROVIDER_CLEARING: 'PROVIDER_CLEARING',
} as const;
export type LedgerAccountType = (typeof LedgerAccount)[keyof typeof LedgerAccount];

export interface LedgerEntryInput {
  /** One of LedgerAccount. */
  accountType: string;
  accountId: string;
  direction: EntryDirection;
  amount: bigint;
  currency?: string;
}

export interface RecordTransactionInput {
  userId: string;
  reference: string;
  type: LedgerTransactionType;
  description?: string;
  status?: TransactionStatus;
  entries: LedgerEntryInput[];
}

/** A Prisma client or a client inside `$transaction(async (tx) => …)`. */
export type Db = Prisma.TransactionClient | PrismaService;

/** Statuses that still hold ("reserve") money that is leaving an account. */
const RESERVING: TransactionStatus[] = [
  TransactionStatus.PENDING,
  TransactionStatus.PROCESSING,
  TransactionStatus.COMPLETED,
];

/**
 * Double-entry ledger. Every movement is one LedgerTransaction with entries
 * whose debits equal its credits, so money can never be created or lost.
 * Balances are always derived from entries; nothing is stored as a number
 * that could drift. Entries are append-only (a database trigger enforces it):
 * only a transaction's STATUS moves (PENDING -> COMPLETED / FAILED).
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /** Validates and writes a balanced transaction. Pass `db` to join an outer DB transaction. */
  async recordTransaction(input: RecordTransactionInput, db: Db = this.prisma) {
    const { userId, reference, entries } = input;
    if (!userId || !reference) {
      throw new BadRequestException('User ID and transaction reference are required.');
    }
    if (!entries || entries.length < 2) {
      throw new BadRequestException('A ledger transaction must contain at least two entries.');
    }

    let debit = 0n;
    let credit = 0n;
    for (const entry of entries) {
      if (typeof entry.amount !== 'bigint' || entry.amount <= 0n) {
        throw new BadRequestException('Ledger entry amounts must be positive.');
      }
      if (entry.direction === EntryDirection.DEBIT) debit += entry.amount;
      else credit += entry.amount;
    }
    if (debit !== credit) {
      throw new BadRequestException('Ledger transaction is not balanced. Debits must equal credits.');
    }

    const status = input.status ?? TransactionStatus.PENDING;
    return db.ledgerTransaction.create({
      data: {
        userId,
        reference,
        type: input.type,
        description: input.description,
        status,
        completedAt: status === TransactionStatus.COMPLETED ? new Date() : null,
        entries: {
          create: entries.map((e) => ({
            accountType: e.accountType,
            accountId: e.accountId,
            direction: e.direction,
            amount: e.amount,
            currency: e.currency ?? 'NGN',
          })),
        },
      },
      include: { entries: true },
    });
  }

  /**
   * Moves a transaction's status only if it is currently in one of `from`.
   * Returns true if it changed. This "compare-and-set" is what makes duplicate
   * webhooks and retries harmless: the second caller simply changes nothing.
   */
  async transition(
    id: string,
    from: TransactionStatus[],
    to: TransactionStatus,
    db: Db = this.prisma,
  ): Promise<boolean> {
    const { count } = await db.ledgerTransaction.updateMany({
      where: { id, status: { in: from } },
      data: {
        status: to,
        ...(to === TransactionStatus.COMPLETED ? { completedAt: new Date() } : {}),
      },
    });
    return count === 1;
  }

  /** Ledger balance = completed credits - completed debits. */
  async getBalance(accountType: string, accountId: string, db: Db = this.prisma): Promise<bigint> {
    const sums = await this.sumByDirection(accountType, accountId, [TransactionStatus.COMPLETED], db);
    return sums.credit - sums.debit;
  }

  /**
   * Available balance = completed credits - (completed + pending debits).
   * Money on its way out is already unavailable, so two splits running close
   * together can never spend the same naira twice.
   */
  async getAvailableBalance(accountType: string, accountId: string, db: Db = this.prisma) {
    const [completed, reserving] = await Promise.all([
      this.sumByDirection(accountType, accountId, [TransactionStatus.COMPLETED], db),
      this.sumByDirection(accountType, accountId, RESERVING, db),
    ]);
    const ledger = completed.credit - completed.debit;
    const available = completed.credit - reserving.debit;
    return { ledger, available, pendingOut: reserving.debit - completed.debit };
  }

  private async sumByDirection(accountType: string, accountId: string, statuses: TransactionStatus[], db: Db) {
    const groups = await db.ledgerEntry.groupBy({
      by: ['direction'],
      where: { accountType, accountId, transaction: { status: { in: statuses } } },
      _sum: { amount: true },
    });
    let credit = 0n;
    let debit = 0n;
    for (const g of groups) {
      const sum = g._sum.amount ?? 0n;
      if (g.direction === EntryDirection.CREDIT) credit += sum;
      else debit += sum;
    }
    return { credit, debit };
  }

  /** Total debits and credits across all of a user's transactions (they must be equal). */
  async reconcileUser(userId: string) {
    const groups = await this.prisma.ledgerEntry.groupBy({
      by: ['direction'],
      where: { transaction: { userId } },
      _sum: { amount: true },
    });
    const total = (d: EntryDirection) => groups.find((g) => g.direction === d)?._sum.amount ?? 0n;
    const debits = total(EntryDirection.DEBIT);
    const credits = total(EntryDirection.CREDIT);
    return { balanced: debits === credits, totalDebits: debits, totalCredits: credits };
  }
}
