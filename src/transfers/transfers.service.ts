import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { isUniqueViolation, lockCollectionAccount } from '../common/db-locks';
import { formatNaira } from '../common/money';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import {
  AccountStatus,
  EntryDirection,
  LedgerTransactionType,
  Prisma,
  SplitItemStatus,
  SplitRunStatus,
  TransactionStatus,
  TransferKind,
  TransferStatus,
} from '../generated/prisma/client';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { LimitsService } from '../limits/limits.service';
import { NotificationsService, NotificationType } from '../notifications/notifications.service';
import { HePaidClient, HePaidError } from '../payments/hepaid.client';
import type { HePaidTransferStatus } from '../payments/hepaid.types';
import { PrismaService } from '../prisma/prisma.service';

const LIVE: TransferStatus[] = [TransferStatus.PENDING, TransferStatus.SUBMITTED];
/** How long a SUBMITTED transfer waits for a webhook before we ask the provider. */
const STUCK_AFTER_MS = 2 * 60 * 1000;
/** How long a PENDING transfer may sit undispatched (e.g. after a crash) before we send it. */
const ORPHAN_AFTER_MS = 60 * 1000;

export interface TransferListQuery extends PaginationQueryDto {
  status?: TransferStatus;
  kind?: TransferKind;
}

/**
 * Moves money at the provider and keeps the ledger in step with what the
 * provider says happened.
 *
 * Safety rules:
 *  - Every Transfer has a unique `reference` that is ALSO sent as the provider
 *    Idempotency-Key. Sending the same attempt twice can never pay twice.
 *  - A database index allows only ONE live (pending/submitted/succeeded)
 *    attempt per split item, so a retry cannot race the original.
 *  - Status changes are compare-and-set (`updateMany where status in …`), so a
 *    duplicate or late webhook changes nothing.
 *  - Unknown outcomes (timeouts, 5xx) stay SUBMITTED and are re-checked by the
 *    reconciler — they are never assumed to have failed.
 */
@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly hepaid: HePaidClient,
    private readonly limits: LimitsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------------------
  // Sending
  // ---------------------------------------------------------------------------

  /** Sends transfers one after another (keeps provider load and ordering simple). */
  async dispatchMany(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.dispatch(id);
      } catch (err) {
        this.logger.error(`Dispatch of transfer ${id} crashed: ${(err as Error).message}`);
      }
    }
  }

  /** Sends one PENDING (or re-sends one stuck SUBMITTED) transfer. Safe to call repeatedly. */
  async dispatch(transferId: string): Promise<void> {
    const t = await this.prisma.transfer.findUnique({
      where: { id: transferId },
      include: { wallet: { select: { name: true } } },
    });
    if (!t || !LIVE.includes(t.status)) return;

    if (t.status === TransferStatus.PENDING) {
      // Claim it, so two workers never both treat it as "first send".
      const claimed = await this.prisma.transfer.updateMany({
        where: { id: t.id, status: TransferStatus.PENDING },
        data: { status: TransferStatus.SUBMITTED, submittedAt: new Date() },
      });
      if (claimed.count === 0) return;
    }

    const amount = Number(t.amount); // provider max is 10^10 kobo, far below 2^53
    const metadata = { transferId: t.id, userId: t.userId };
    try {
      if (t.kind === TransferKind.BANK_TRANSFER) {
        const res = await this.hepaid.createTransfer(
          {
            reference: t.reference,
            amount,
            narration: 'PaySplit salary split',
            recipient: {
              bankCode: t.recipientBankCode!,
              bankName: t.recipientBankName,
              accountNumber: t.recipientAccount!,
              accountName: t.recipientName!,
            },
            metadata,
          },
          t.reference,
        );
        await this.prisma.transfer.update({
          where: { id: t.id },
          data: {
            providerId: res.id,
            fee: res.fee !== null && res.fee !== undefined ? BigInt(res.fee) : null,
            lastCheckedAt: new Date(),
          },
        });
        await this.applyProviderStatus(t.id, res.status, res.failureReason);
      } else {
        const account = await this.prisma.salaryAccount.findUnique({ where: { userId: t.userId } });
        if (!account?.savingsVaultReference || account.savingsVaultStatus !== AccountStatus.ACTIVE) {
          await this.markFailed(
            t.id,
            'Savings vault is not set up yet. Complete POST /collection-account, then retry.',
          );
          return;
        }
        // Wallet credits settle inside the request: 200 = money is in the vault.
        const res = await this.hepaid.creditWallet(
          account.savingsVaultReference,
          {
            reference: t.reference,
            amount,
            narration: `PaySplit savings: ${t.wallet?.name ?? 'wallet'}`.slice(0, 100),
            metadata,
          },
          t.reference,
        );
        await this.prisma.transfer.update({
          where: { id: t.id },
          data: { providerId: res.id, lastCheckedAt: new Date() },
        });
        await this.markSucceeded(t.id);
      }
    } catch (err) {
      if (err instanceof HePaidError && err.code === 'duplicate_reference') {
        // The provider ALREADY has a movement with this reference. Never treat that as a
        // failure (that would free the money and allow paying twice): adopt its real status.
        if (t.kind === TransferKind.SAVINGS_CREDIT) {
          await this.markSucceeded(t.id); // wallet credits settle synchronously
        } else {
          const existing = await this.hepaid.getTransfer(t.reference).catch(() => null);
          if (existing) {
            await this.prisma.transfer.update({
              where: { id: t.id },
              data: { providerId: existing.id, lastCheckedAt: new Date() },
            });
            await this.applyProviderStatus(t.id, existing.status, existing.failureReason);
          }
        }
      } else if (err instanceof HePaidError && !err.retryable) {
        await this.markFailed(t.id, `${err.code}: ${err.message}`.slice(0, 300));
      } else {
        // Outcome unknown. Leave it SUBMITTED; the reconciler re-checks with the same key.
        this.logger.warn(`Transfer ${t.reference} outcome unknown: ${(err as Error).message}`);
        await this.prisma.transfer.update({
          where: { id: t.id },
          data: { lastCheckedAt: new Date(), failureReason: 'Awaiting provider confirmation' },
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Outcomes (from the API response, a webhook, or the reconciler)
  // ---------------------------------------------------------------------------

  /** Called for transfer.succeeded / failed / reversed webhooks. Returns false for unknown references. */
  async handleProviderUpdate(update: {
    reference: string;
    status: HePaidTransferStatus;
    failureReason?: string | null;
    providerId?: string;
    fee?: number | null;
  }): Promise<boolean> {
    const t = await this.prisma.transfer.findUnique({ where: { reference: update.reference } });
    if (!t) return false;
    if (!t.providerId && update.providerId) {
      await this.prisma.transfer.update({
        where: { id: t.id },
        data: { providerId: update.providerId, fee: update.fee != null ? BigInt(update.fee) : t.fee },
      });
    }
    await this.applyProviderStatus(t.id, update.status, update.failureReason ?? null);
    return true;
  }

  private async applyProviderStatus(id: string, status: HePaidTransferStatus, reason: string | null) {
    if (status === 'Succeeded') await this.markSucceeded(id);
    else if (status === 'Failed') await this.markFailed(id, reason ?? 'Transfer failed at the bank.');
    else if (status === 'Reversed') await this.markReversed(id, reason ?? 'The bank returned the money.');
    // Pending / Processing: nothing to do yet.
  }

  async markSucceeded(id: string) {
    const changed = await this.prisma.$transaction(async (tx) => {
      const t = await tx.transfer.findUnique({ where: { id } });
      if (!t) return false;
      const { count } = await tx.transfer.updateMany({
        where: { id, status: { in: LIVE } },
        data: { status: TransferStatus.SUCCEEDED, completedAt: new Date(), failureReason: null },
      });
      if (count === 0) return false;
      await this.ledger.transition(
        t.ledgerTransactionId,
        [TransactionStatus.PENDING, TransactionStatus.PROCESSING],
        TransactionStatus.COMPLETED,
        tx,
      );
      return true;
    });
    if (changed) await this.refreshRunStatus(id);
  }

  async markFailed(id: string, reason: string) {
    const t = await this.prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findUnique({ where: { id } });
      if (!current) return null;
      const { count } = await tx.transfer.updateMany({
        where: { id, status: { in: LIVE } },
        data: { status: TransferStatus.FAILED, failureReason: reason, completedAt: new Date() },
      });
      if (count === 0) return null;
      // FAILED ledger transactions no longer reserve money: it is available again.
      await this.ledger.transition(
        current.ledgerTransactionId,
        [TransactionStatus.PENDING, TransactionStatus.PROCESSING],
        TransactionStatus.FAILED,
        tx,
      );
      return current;
    });
    if (!t) return;
    await this.notifications.notify({
      userId: t.userId,
      type: NotificationType.TRANSFER_FAILED,
      title: t.kind === TransferKind.BANK_TRANSFER ? 'A transfer failed' : 'A savings move failed',
      body: `${formatNaira(t.amount)} to ${t.recipientName ?? 'your savings'} could not be completed (${reason}). The money is back in your collection account and you can retry it.`,
      data: { transferId: t.id, reference: t.reference },
    });
    await this.refreshRunStatus(id);
  }

  /**
   * The bank returned money after a transfer. If we had already counted it as
   * paid, we add a NEW balancing ledger transaction (history is never edited).
   */
  async markReversed(id: string, reason: string) {
    const t = await this.prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findUnique({ where: { id } });
      if (!current) return null;
      if (LIVE.includes(current.status)) {
        // Never confirmed as paid: just release the reservation.
        const { count } = await tx.transfer.updateMany({
          where: { id, status: { in: LIVE } },
          data: { status: TransferStatus.REVERSED, failureReason: reason, completedAt: new Date() },
        });
        if (count === 0) return null;
        await this.ledger.transition(
          current.ledgerTransactionId,
          [TransactionStatus.PENDING, TransactionStatus.PROCESSING],
          TransactionStatus.FAILED,
          tx,
        );
        return current;
      }
      if (current.kind !== TransferKind.BANK_TRANSFER || !current.beneficiaryId) return null;
      const { count } = await tx.transfer.updateMany({
        where: { id, status: TransferStatus.SUCCEEDED },
        data: { status: TransferStatus.REVERSED, failureReason: reason },
      });
      if (count === 0) return null;
      const collectionId = await lockCollectionAccount(tx, current.userId);
      await this.ledger.recordTransaction(
        {
          userId: current.userId,
          reference: `${current.reference}_reversal`,
          type: LedgerTransactionType.TRANSFER_REVERSAL,
          description: `Reversal: ${current.recipientName ?? 'transfer'} returned by the bank`,
          status: TransactionStatus.COMPLETED,
          entries: [
            {
              accountType: LedgerAccount.BENEFICIARY,
              accountId: current.beneficiaryId!,
              direction: EntryDirection.DEBIT,
              amount: current.amount,
            },
            {
              accountType: LedgerAccount.COLLECTION,
              accountId: collectionId!,
              direction: EntryDirection.CREDIT,
              amount: current.amount,
            },
          ],
        },
        tx,
      );
      return current;
    });
    if (!t) return;
    await this.notifications.notify({
      userId: t.userId,
      type: NotificationType.TRANSFER_REVERSED,
      title: 'A transfer was returned',
      body: `${formatNaira(t.amount)} sent to ${t.recipientName ?? 'a beneficiary'} was returned by the bank (${reason}). It is back in your collection account.`,
      data: { transferId: t.id, reference: t.reference },
    });
    await this.refreshRunStatus(id);
  }

  /**
   * Recomputes a split run's status from its transfers. Sends the
   * "split completed" notification once, when the run leaves PROCESSING.
   */
  async refreshRunStatus(transferId: string) {
    const t = await this.prisma.transfer.findUnique({
      where: { id: transferId },
      select: { splitItem: { select: { splitRunId: true } } },
    });
    if (!t) return;
    const run = await this.prisma.splitRun.findUnique({
      where: { id: t.splitItem.splitRunId },
      include: { items: { include: { transfers: { orderBy: { attempt: 'desc' }, take: 1 } } } },
    });
    if (!run) return;
    const refreshable: SplitRunStatus[] = [
      SplitRunStatus.PROCESSING,
      SplitRunStatus.PARTIALLY_COMPLETED,
      SplitRunStatus.FAILED,
    ];
    if (!refreshable.includes(run.status)) return;

    const allocated = run.items.filter((i) => i.status === SplitItemStatus.ALLOCATED);
    const latest = allocated.map((i) => i.transfers[0]).filter(Boolean);
    if (latest.some((x) => LIVE.includes(x.status))) return; // still in flight

    const paid = latest.filter((x) => x.status === TransferStatus.SUCCEEDED);
    const paidTotal = paid.reduce((s, x) => s + x.amount, 0n);
    const everythingPaid = paid.length === run.items.length;
    const next = everythingPaid
      ? SplitRunStatus.COMPLETED
      : paid.length > 0
        ? SplitRunStatus.PARTIALLY_COMPLETED
        : SplitRunStatus.FAILED;
    if (next === run.status) return;

    const { count } = await this.prisma.splitRun.updateMany({
      where: { id: run.id, status: run.status },
      data: { status: next, completedAt: new Date() },
    });
    if (count === 0 || run.status !== SplitRunStatus.PROCESSING) return;

    const kept = run.amount - paidTotal;
    await this.notifications.notify({
      userId: run.userId,
      type: NotificationType.SPLIT_COMPLETED,
      title: next === SplitRunStatus.COMPLETED ? 'Your split is complete' : 'Your split finished with some issues',
      body:
        `Split of ${formatNaira(run.amount)}: ${formatNaira(paidTotal)} was sent or saved across ${paid.length} ` +
        `destination(s). ${formatNaira(kept)} stays in your collection account.` +
        (next === SplitRunStatus.COMPLETED ? '' : ' Check the split details for items that were skipped or failed.'),
      data: { splitRunId: run.id, status: next },
    });
  }

  // ---------------------------------------------------------------------------
  // Retry (a NEW attempt for a failed item — never a re-send of a failed one)
  // ---------------------------------------------------------------------------
  async retry(userId: string, transferId: string) {
    const failed = await this.prisma.transfer.findFirst({ where: { id: transferId, userId } });
    if (!failed) throw new NotFoundException('Transfer not found.');
    const retryable: TransferStatus[] = [TransferStatus.FAILED, TransferStatus.REVERSED];
    if (!retryable.includes(failed.status)) {
      throw new ConflictException(`Only failed or reversed transfers can be retried (this one is ${failed.status}).`);
    }
    const newer = await this.prisma.transfer.findFirst({
      where: { splitItemId: failed.splitItemId, attempt: { gt: failed.attempt } },
    });
    if (newer) throw new ConflictException('This transfer was already retried. Retry the latest attempt instead.');

    const limits = await this.limits.forUser(userId);
    if (!limits.canDisburse) throw new ForbiddenException('Verify your identity before moving money.');
    if (failed.kind === TransferKind.BANK_TRANSFER) {
      if (failed.amount > limits.maxPerTransfer)
        throw new ForbiddenException('This amount is above your per-transfer limit.');
      const used = await this.limits.outflowToday(userId);
      if (used + failed.amount > limits.dailyOutflow)
        throw new ForbiddenException('This would exceed your daily transfer limit.');
    }

    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const collectionId = await lockCollectionAccount(tx, userId);
        if (!collectionId) throw new ConflictException('No collection account.');
        const { available } = await this.ledger.getAvailableBalance(LedgerAccount.COLLECTION, collectionId, tx);
        if (available < failed.amount) {
          throw new ConflictException(
            `Not enough money in the collection account (${formatNaira(available)} available, ${formatNaira(failed.amount)} needed).`,
          );
        }
        const attempt = failed.attempt + 1;
        const reference = `ps_${failed.splitItemId}_${attempt}`;
        const destination =
          failed.kind === TransferKind.SAVINGS_CREDIT
            ? { accountType: LedgerAccount.WALLET, accountId: failed.walletId! }
            : { accountType: LedgerAccount.BENEFICIARY, accountId: failed.beneficiaryId! };
        const ltx = await this.ledger.recordTransaction(
          {
            userId,
            reference,
            type:
              failed.kind === TransferKind.SAVINGS_CREDIT
                ? LedgerTransactionType.SAVINGS_CREDIT
                : LedgerTransactionType.BANK_TRANSFER,
            description: `Retry (attempt ${attempt}): ${failed.recipientName ?? 'transfer'}`,
            status: TransactionStatus.PENDING,
            entries: [
              {
                accountType: LedgerAccount.COLLECTION,
                accountId: collectionId,
                direction: EntryDirection.DEBIT,
                amount: failed.amount,
              },
              { ...destination, direction: EntryDirection.CREDIT, amount: failed.amount },
            ],
          },
          tx,
        );
        const t = await tx.transfer.create({
          data: {
            userId,
            splitItemId: failed.splitItemId,
            attempt,
            kind: failed.kind,
            walletId: failed.walletId,
            beneficiaryId: failed.beneficiaryId,
            amount: failed.amount,
            currency: failed.currency,
            reference,
            ledgerTransactionId: ltx.id,
            recipientName: failed.recipientName,
            recipientAccount: failed.recipientAccount,
            recipientBankCode: failed.recipientBankCode,
            recipientBankName: failed.recipientBankName,
          },
        });
        const item = await tx.splitItem.findUniqueOrThrow({ where: { id: failed.splitItemId } });
        await tx.splitRun.update({
          where: { id: item.splitRunId },
          data: { status: SplitRunStatus.PROCESSING, completedAt: null },
        });
        return t;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('A retry for this transfer is already in progress.');
      throw err;
    }

    await this.audit.record({
      userId,
      action: AuditAction.TRANSFER_RETRIED,
      entityType: 'transfer',
      entityId: created.id,
      metadata: { previousTransferId: failed.id, attempt: created.attempt },
    });
    await this.dispatch(created.id);
    return this.findOne(userId, created.id);
  }

  // ---------------------------------------------------------------------------
  // Reconciliation (runs every minute from the scheduler)
  // ---------------------------------------------------------------------------
  async reconcile(): Promise<{ checked: number; dispatched: number }> {
    const now = Date.now();
    const orphans = await this.prisma.transfer.findMany({
      where: { status: TransferStatus.PENDING, createdAt: { lt: new Date(now - ORPHAN_AFTER_MS) } },
      select: { id: true },
      take: 25,
    });
    await this.dispatchMany(orphans.map((o) => o.id));

    const stuck = await this.prisma.transfer.findMany({
      where: { status: TransferStatus.SUBMITTED, updatedAt: { lt: new Date(now - STUCK_AFTER_MS) } },
      take: 25,
    });
    for (const t of stuck) {
      try {
        if (t.kind === TransferKind.BANK_TRANSFER && t.providerId) {
          const res = await this.hepaid.getTransfer(t.reference);
          await this.prisma.transfer.update({ where: { id: t.id }, data: { lastCheckedAt: new Date() } });
          await this.applyProviderStatus(t.id, res.status, res.failureReason);
        } else {
          // We never got a response: re-send with the SAME idempotency key.
          await this.dispatch(t.id);
        }
      } catch (err) {
        if (err instanceof HePaidError && err.code === 'not_found') {
          await this.dispatch(t.id); // provider never saw it: safe to send (same key)
        } else {
          this.logger.warn(`Reconcile ${t.reference} failed: ${(err as Error).message}`);
          await this.prisma.transfer.update({ where: { id: t.id }, data: { lastCheckedAt: new Date() } });
        }
      }
    }
    return { checked: stuck.length, dispatched: orphans.length };
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------
  async list(userId: string, q: TransferListQuery) {
    const where: Prisma.TransferWhereInput = { userId, status: q.status, kind: q.kind };
    const [items, total] = await Promise.all([
      this.prisma.transfer.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.transfer.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async findOne(userId: string, id: string) {
    const t = await this.prisma.transfer.findFirst({
      where: { id, userId },
      include: { splitItem: { select: { splitRunId: true, destinationName: true, ruleType: true, ruleValue: true } } },
    });
    if (!t) throw new NotFoundException('Transfer not found.');
    return t;
  }
}
