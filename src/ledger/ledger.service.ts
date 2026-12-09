import { BadRequestException, Injectable } from '@nestjs/common';
import { EntryDirection, TransactionStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface LedgerEntryInput {
  accountType: string;
  accountId: string;
  direction: EntryDirection;
  amount: bigint;
  currency?: string;
}

/** Internal service: other modules record movements; clients can only read. */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async recordTransaction(
    userId: string,
    reference: string,
    entries: LedgerEntryInput[],
    status: TransactionStatus = TransactionStatus.PENDING,
  ) {
    if (!userId || !reference) {
      throw new BadRequestException('User ID and transaction reference are required.');
    }
    if (!entries || entries.length < 2) {
      throw new BadRequestException('A ledger transaction must contain at least two entries.');
    }

    let debit = 0n;
    let credit = 0n;
    for (const entry of entries) {
      if (entry.amount <= 0n) {
        throw new BadRequestException('Ledger entry amounts must be positive.');
      }
      if (entry.direction === EntryDirection.DEBIT) debit += entry.amount;
      else credit += entry.amount;
    }
    if (debit !== credit) {
      throw new BadRequestException('Ledger transaction is not balanced. Debits must equal credits.');
    }

    // A nested write is atomic; a repeated reference hits the unique index (HTTP 409).
    return this.prisma.ledgerTransaction.create({
      data: {
        userId,
        reference,
        status,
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

  findAll(userId: string) {
    return this.prisma.ledgerTransaction.findMany({
      where: { userId },
      include: { entries: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Balance = credits - debits over COMPLETED transactions. Never stored, always derived. */
  async getBalance(accountType: string, accountId: string): Promise<bigint> {
    const groups = await this.prisma.ledgerEntry.groupBy({
      by: ['direction'],
      where: {
        accountType,
        accountId,
        transaction: { status: TransactionStatus.COMPLETED },
      },
      _sum: { amount: true },
    });
    let balance = 0n;
    for (const g of groups) {
      const sum = g._sum.amount ?? 0n;
      balance += g.direction === EntryDirection.CREDIT ? sum : -sum;
    }
    return balance;
  }
}
