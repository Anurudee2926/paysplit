import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isUniqueViolation, lockCollectionAccount } from '../common/db-locks';
import { formatNaira, minBigInt } from '../common/money';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import {
  DestinationType,
  EntryDirection,
  LedgerTransactionType,
  Prisma,
  SplitRunStatus,
  SplitTrigger,
  TransactionStatus,
  TransferKind,
} from '../generated/prisma/client';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { LimitsService, PROVIDER_MIN_AMOUNT } from '../limits/limits.service';
import { NotificationsService, NotificationType } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { planSplit } from '../split-engine/split-engine';
import { TransfersService } from '../transfers/transfers.service';

export interface RunSplitInput {
  userId: string;
  trigger: SplitTrigger;
  /** Unique per user: "payin:<id>", "schedule:<date>", "manual:<idempotency key>". */
  cycleKey: string;
  payInId?: string;
  /** MANUAL only: split this much (default = everything available). */
  amount?: bigint;
  /** Wait for provider calls (manual API call) or run them in the background (webhook / cron). */
  dispatch: 'await' | 'background';
}

const RUN_INCLUDE = {
  items: {
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    include: { transfers: { orderBy: { attempt: 'asc' } } },
  },
} satisfies Prisma.SplitRunInclude;

/**
 * Executes the split engine for real.
 *
 * 1. One DB transaction locks the user's collection account, reads the
 *    AVAILABLE balance, plans the split, and writes the run, its items, a
 *    PENDING ledger transaction and a PENDING transfer for every allocation
 *    ("reserve"). If anything fails, nothing is written.
 * 2. After commit, transfers are sent to the provider ("dispatch").
 *
 * (userId, cycleKey) is UNIQUE in the database, so the same pay cycle, pay-in
 * or manual request can never be split twice — even with two servers racing.
 */
@Injectable()
export class SplitsService {
  private readonly logger = new Logger(SplitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly transfers: TransfersService,
    private readonly notifications: NotificationsService,
  ) {}

  async run(input: RunSplitInput) {
    const { userId, cycleKey } = input;
    const existing = await this.prisma.splitRun.findUnique({ where: { userId_cycleKey: { userId, cycleKey } } });
    if (existing) return { created: false, run: await this.findOne(userId, existing.id) };

    let transferIds: string[] = [];
    let runId: string;
    try {
      runId = await this.prisma.$transaction(
        async (tx) => {
          transferIds = [];
          return this.reserve(tx, input, transferIds);
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Another worker created this exact run a moment ago.
        const raced = await this.prisma.splitRun.findUnique({ where: { userId_cycleKey: { userId, cycleKey } } });
        if (raced) return { created: false, run: await this.findOne(userId, raced.id) };
      }
      throw err;
    }

    const run = await this.prisma.splitRun.findUniqueOrThrow({ where: { id: runId } });
    if (run.status === SplitRunStatus.BLOCKED) {
      await this.notifications.notify({
        userId,
        type: NotificationType.SPLIT_BLOCKED,
        title: 'Salary received — verification needed',
        body: 'Money arrived in your collection account, but it cannot be split until you verify your identity. It is safe and waiting for you.',
        data: { splitRunId: run.id },
      });
    }

    if (transferIds.length) {
      if (input.dispatch === 'await') {
        await this.transfers.dispatchMany(transferIds);
      } else {
        void this.transfers
          .dispatchMany(transferIds)
          .catch((e: unknown) => this.logger.error(`Background dispatch failed: ${String(e)}`));
      }
    }
    return { created: true, run: await this.findOne(userId, runId) };
  }

  /** Step 1 (inside the DB transaction). Returns the new run id. */
  private async reserve(tx: Prisma.TransactionClient, input: RunSplitInput, transferIds: string[]): Promise<string> {
    const { userId, trigger, cycleKey, payInId } = input;
    const base = { userId, trigger, cycleKey, payInId };
    const finished = (status: SplitRunStatus, statusReason: string, amount = 0n) =>
      tx.splitRun
        .create({ data: { ...base, status, statusReason, amount, remaining: amount, completedAt: new Date() } })
        .then((r) => r.id);

    const collectionId = await lockCollectionAccount(tx, userId);
    if (!collectionId) return finished(SplitRunStatus.SKIPPED, 'No collection account yet.');

    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true } });
    const limits = this.limits.forStatus(user.kycStatus);
    if (!limits.canDisburse) {
      return finished(SplitRunStatus.BLOCKED, 'Identity verification (KYC) is required before money can be split.');
    }

    const { available } = await this.ledger.getAvailableBalance(LedgerAccount.COLLECTION, collectionId, tx);
    let amount: bigint;
    if (trigger === SplitTrigger.PAY_IN && payInId) {
      const payIn = await tx.payIn.findUniqueOrThrow({ where: { id: payInId } });
      amount = minBigInt(payIn.amount, available);
    } else if (input.amount !== undefined) {
      if (input.amount > available) {
        throw new ConflictException(`Only ${formatNaira(available)} is available to split.`);
      }
      amount = input.amount;
    } else {
      amount = available;
    }
    if (amount <= 0n) return finished(SplitRunStatus.SKIPPED, 'No funds available in the collection account.');

    const rules = await tx.allocationRule.findMany({
      where: { userId, isActive: true },
      include: { wallet: true, beneficiary: true },
    });
    const usable = rules.filter(
      (r) => (r.wallet && !r.wallet.deletedAt) || (r.beneficiary && !r.beneficiary.deletedAt),
    );
    if (!usable.length) return finished(SplitRunStatus.SKIPPED, 'No active split rules.', amount);

    const usedToday = await this.limits.outflowToday(userId, tx);
    const plan = planSplit(
      amount,
      usable.map((r) => ({
        id: r.id,
        type: r.type,
        value: r.value,
        priority: r.priority,
        createdAt: r.createdAt,
        isOutflow: !!r.beneficiaryId,
      })),
      {
        minPerItem: PROVIDER_MIN_AMOUNT,
        maxPerOutflow: limits.maxPerTransfer,
        outflowBudget: limits.dailyOutflow > usedToday ? limits.dailyOutflow - usedToday : 0n,
      },
    );

    const nothingFunded = plan.totalAllocated === 0n;
    const run = await tx.splitRun.create({
      data: {
        ...base,
        amount,
        totalAllocated: plan.totalAllocated,
        remaining: plan.remaining,
        status: nothingFunded ? SplitRunStatus.FAILED : SplitRunStatus.PROCESSING,
        statusReason: nothingFunded ? 'No rule could be funded (amounts, minimums or limits).' : null,
        completedAt: nothingFunded ? new Date() : null,
      },
    });

    const byId = new Map(usable.map((r) => [r.id, r]));
    for (const item of plan.items) {
      const rule = byId.get(item.ruleId)!;
      const toWallet = !!rule.walletId;
      const destinationName = toWallet
        ? rule.wallet!.name
        : (rule.beneficiary!.nickname ?? rule.beneficiary!.accountName);
      const splitItem = await tx.splitItem.create({
        data: {
          splitRunId: run.id,
          ruleId: rule.id,
          destinationType: toWallet ? DestinationType.WALLET : DestinationType.BENEFICIARY,
          walletId: rule.walletId,
          beneficiaryId: rule.beneficiaryId,
          destinationName,
          ruleType: rule.type,
          ruleValue: rule.value,
          priority: rule.priority,
          requested: item.requested,
          allocated: item.allocated,
          status: item.status,
        },
      });
      if (item.status !== 'ALLOCATED') continue;

      const reference = `ps_${splitItem.id}_1`;
      const ltx = await this.ledger.recordTransaction(
        {
          userId,
          reference,
          type: toWallet ? LedgerTransactionType.SAVINGS_CREDIT : LedgerTransactionType.BANK_TRANSFER,
          description: toWallet ? `Save to ${destinationName}` : `Transfer to ${destinationName}`,
          status: TransactionStatus.PENDING,
          entries: [
            {
              accountType: LedgerAccount.COLLECTION,
              accountId: collectionId,
              direction: EntryDirection.DEBIT,
              amount: item.allocated,
            },
            {
              accountType: toWallet ? LedgerAccount.WALLET : LedgerAccount.BENEFICIARY,
              accountId: (rule.walletId ?? rule.beneficiaryId)!,
              direction: EntryDirection.CREDIT,
              amount: item.allocated,
            },
          ],
        },
        tx,
      );
      const transfer = await tx.transfer.create({
        data: {
          userId,
          splitItemId: splitItem.id,
          attempt: 1,
          kind: toWallet ? TransferKind.SAVINGS_CREDIT : TransferKind.BANK_TRANSFER,
          walletId: rule.walletId,
          beneficiaryId: rule.beneficiaryId,
          amount: item.allocated,
          reference,
          ledgerTransactionId: ltx.id,
          recipientName: toWallet ? rule.wallet!.name : rule.beneficiary!.accountName,
          recipientAccount: rule.beneficiary?.accountNumber,
          recipientBankCode: rule.beneficiary?.bankCode,
          recipientBankName: rule.beneficiary?.bankName,
        },
      });
      transferIds.push(transfer.id);
    }
    return run.id;
  }

  async list(userId: string, q: PaginationQueryDto & { status?: SplitRunStatus }) {
    const where: Prisma.SplitRunWhereInput = { userId, status: q.status };
    const [items, total] = await Promise.all([
      this.prisma.splitRun.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.splitRun.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async findOne(userId: string, id: string) {
    const run = await this.prisma.splitRun.findFirst({ where: { id, userId }, include: RUN_INCLUDE });
    if (!run) throw new NotFoundException('Split run not found.');
    const paid = run.items
      .flatMap((i) => i.transfers)
      .filter((t) => t.status === 'SUCCEEDED')
      .reduce((s, t) => s + t.amount, 0n);
    return { ...run, totalPaid: paid };
  }
}
