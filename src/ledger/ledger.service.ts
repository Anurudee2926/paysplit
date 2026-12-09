
import { Injectable, BadRequestException } from '@nestjs/common';
import {
  EntryDirection,
  TransactionStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

interface LedgerEntryInput {
  accountType: string;
  accountId: string;
  direction: EntryDirection;
  amount: bigint;
  currency?: string;
}

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async recordTransaction(
    userId: string,
    reference: string,
    entries: LedgerEntryInput[],
  ) {
    if (!entries || entries.length < 2) {
      throw new BadRequestException(
        'A ledger transaction must contain at least two entries.',
      );
    }

    if (!userId || !reference) {
      throw new BadRequestException(
        'User ID and transaction reference are required.',
      );
    }

    let totalDebit = BigInt(0);
    let totalCredit = BigInt(0);

    for (const entry of entries) {
      if (entry.amount <= BigInt(0)) {
        throw new BadRequestException(
          'Ledger entry amounts must be positive.',
        );
      }

      if (entry.direction === EntryDirection.DEBIT) {
        totalDebit += entry.amount;
      } else if (entry.direction === EntryDirection.CREDIT) {
        totalCredit += entry.amount;
      }
    }

    if (totalDebit !== totalCredit) {
      throw new BadRequestException(
        'Ledger transaction is not balanced. Debits must equal credits.',
      );
    }

    // Prisma nested writes are atomic.
    // We do not need an explicit interactive transaction here.
    return this.prisma.ledgerTransaction.create({
      data: {
        userId,
        reference,
        status: TransactionStatus.PENDING,
        entries: {
          create: entries.map((entry) => ({
            accountType: entry.accountType,
            accountId: entry.accountId,
            direction: entry.direction,
            amount: entry.amount,
            currency: entry.currency ?? 'NGN',
          })),
        },
      },
      include: {
        entries: true,
      },
    });
  }

  async findAll(userId: string) {
    return this.prisma.ledgerTransaction.findMany({
      where: { userId },
      include: { entries: true },
      orderBy: { createdAt: 'desc' },
    });
  }
}
