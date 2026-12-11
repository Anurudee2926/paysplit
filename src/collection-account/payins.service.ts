import { Injectable, Logger } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { isUniqueViolation } from '../common/db-locks';
import { formatNaira } from '../common/money';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import {
  EntryDirection,
  LedgerTransactionType,
  PayInSource,
  SplitTrigger,
  TransactionStatus,
} from '../generated/prisma/client';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { NotificationsService, NotificationType } from '../notifications/notifications.service';
import type { HePaidTransaction } from '../payments/hepaid.types';
import { PrismaService } from '../prisma/prisma.service';
import { SplitsService } from '../splits/splits.service';

export interface RecordPayInInput {
  userId: string;
  salaryAccountId: string;
  source: PayInSource;
  providerReference: string;
  providerTransactionId?: string;
  grossAmount: bigint;
  fee: bigint;
  amount: bigint;
  sender?: { name?: string; accountNumber?: string; bankCode?: string };
}

/**
 * What actually lands for the user from a HePaid transaction.
 * If the customer paid the fee on top, we receive `amount`; otherwise the fee
 * comes out of it. When unsure we take the LOWER figure — we must never
 * credit money we did not receive.
 */
export function netFromHePaidTransaction(tx: HePaidTransaction): { gross: bigint; fee: bigint; net: bigint } {
  const gross = BigInt(Math.trunc(tx.amount));
  const fee = BigInt(Math.trunc(tx.fee ?? 0));
  const customerPaidFee = tx.feeBearer === 'Customer' || tx.feePaidBy === 'Customer';
  const net = customerPaidFee ? gross : gross - fee;
  return { gross, fee: customerPaidFee ? 0n : fee, net: net > 0n ? net : 0n };
}

@Injectable()
export class PayInsService {
  private readonly logger = new Logger(PayInsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly splits: SplitsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Credits the collection account for money that arrived, exactly once
   * (PayIn.providerReference is UNIQUE), then auto-splits it if enabled.
   */
  async record(input: RecordPayInInput) {
    if (input.amount <= 0n) {
      this.logger.warn(`Ignoring non-positive pay-in ${input.providerReference}`);
      return { created: false, payIn: null };
    }
    const existing = await this.prisma.payIn.findUnique({ where: { providerReference: input.providerReference } });
    if (existing) return { created: false, payIn: existing };

    let payIn;
    try {
      payIn = await this.prisma.$transaction(async (tx) => {
        const ltx = await this.ledger.recordTransaction(
          {
            userId: input.userId,
            reference: `payin_${input.providerReference}`,
            type: LedgerTransactionType.PAY_IN,
            description:
              input.source === PayInSource.SIMULATED
                ? 'Simulated pay-in (development only)'
                : `Salary received${input.sender?.name ? ` from ${input.sender.name}` : ''}`,
            status: TransactionStatus.COMPLETED,
            entries: [
              {
                accountType: LedgerAccount.PROVIDER_CLEARING,
                accountId: 'hepaid',
                direction: EntryDirection.DEBIT,
                amount: input.amount,
              },
              {
                accountType: LedgerAccount.COLLECTION,
                accountId: input.salaryAccountId,
                direction: EntryDirection.CREDIT,
                amount: input.amount,
              },
            ],
          },
          tx,
        );
        return tx.payIn.create({
          data: {
            userId: input.userId,
            salaryAccountId: input.salaryAccountId,
            source: input.source,
            providerReference: input.providerReference,
            providerTransactionId: input.providerTransactionId,
            grossAmount: input.grossAmount,
            fee: input.fee,
            amount: input.amount,
            senderName: input.sender?.name,
            senderAccountNumber: input.sender?.accountNumber,
            senderBankCode: input.sender?.bankCode,
            ledgerTransactionId: ltx.id,
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await this.prisma.payIn.findUnique({ where: { providerReference: input.providerReference } });
        return { created: false, payIn: raced };
      }
      throw err;
    }

    await this.audit.record({
      userId: input.userId,
      action: AuditAction.PAYIN_RECEIVED,
      entityType: 'pay_in',
      entityId: payIn.id,
      metadata: { amount: payIn.amount.toString(), source: payIn.source },
    });
    await this.notifications.notify({
      userId: input.userId,
      type: NotificationType.PAYIN_RECEIVED,
      title: 'Money received',
      body: `${formatNaira(payIn.amount)} arrived in your PaySplit collection account.`,
      data: { payInId: payIn.id },
    });

    // Auto-split this pay-in unless the user turned that off.
    const schedule = await this.prisma.splitSchedule.findUnique({ where: { userId: input.userId } });
    if (!schedule || schedule.autoSplitOnPayIn) {
      try {
        await this.splits.run({
          userId: input.userId,
          trigger: SplitTrigger.PAY_IN,
          cycleKey: `payin:${payIn.id}`,
          payInId: payIn.id,
          dispatch: 'background',
        });
      } catch (err) {
        // The money is safely credited; the scheduler or a manual run can split it later.
        this.logger.error(`Auto-split for pay-in ${payIn.id} failed: ${(err as Error).message}`);
      }
    }
    return { created: true, payIn };
  }

  async list(userId: string, q: PaginationQueryDto) {
    const where = { userId };
    const [items, total] = await Promise.all([
      this.prisma.payIn.findMany({ where, orderBy: { receivedAt: 'desc' }, ...skipTake(q) }),
      this.prisma.payIn.count({ where }),
    ]);
    return toPage(items, total, q);
  }
}
