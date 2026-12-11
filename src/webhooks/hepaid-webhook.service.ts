import { BadRequestException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { netFromHePaidTransaction, PayInsService } from '../collection-account/payins.service';
import { TEST_PAYIN_PURPOSE } from '../collection-account/collection-account.service';
import { isUniqueViolation } from '../common/db-locks';
import { PayInSource, Prisma, WebhookStatus } from '../generated/prisma/client';
import { HePaidClient } from '../payments/hepaid.client';
import type { HePaidTransaction, HePaidTransfer, HePaidWebhookEvent } from '../payments/hepaid.types';
import { PrismaService } from '../prisma/prisma.service';
import { TransfersService } from '../transfers/transfers.service';

type Outcome = 'PROCESSED' | 'IGNORED';

/**
 * Handles HePaid webhooks after the signature has been checked.
 *  - Every event is stored once (unique provider + event id). A retry of an
 *    event we already processed is acknowledged and skipped.
 *  - If processing throws, we answer 500 so HePaid retries later.
 */
@Injectable()
export class HePaidWebhookService {
  private readonly logger = new Logger(HePaidWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hepaid: HePaidClient,
    private readonly payIns: PayInsService,
    private readonly transfers: TransfersService,
  ) {}

  async handle(event: HePaidWebhookEvent) {
    if (!event?.id || !event?.type) throw new BadRequestException('Malformed webhook event.');

    let record;
    try {
      record = await this.prisma.webhookEvent.create({
        data: {
          provider: 'hepaid',
          eventId: event.id,
          eventType: event.type,
          payload: event as unknown as Prisma.InputJsonValue,
          attempts: 1,
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      record = await this.prisma.webhookEvent.findUniqueOrThrow({
        where: { provider_eventId: { provider: 'hepaid', eventId: event.id } },
      });
      if (record.status === WebhookStatus.PROCESSED || record.status === WebhookStatus.IGNORED) {
        return { received: true, duplicate: true };
      }
      await this.prisma.webhookEvent.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
    }

    try {
      const outcome = await this.process(event);
      await this.prisma.webhookEvent.update({
        where: { id: record.id },
        data: { status: outcome, processedAt: new Date(), error: null },
      });
      return { received: true, outcome };
    } catch (err) {
      const message = (err as Error).message.slice(0, 500);
      this.logger.error(`Webhook ${event.type} ${event.id} failed: ${message}`);
      await this.prisma.webhookEvent.update({
        where: { id: record.id },
        data: { status: WebhookStatus.FAILED, error: message },
      });
      throw new InternalServerErrorException('Webhook processing failed; please retry.');
    }
  }

  private async process(event: HePaidWebhookEvent): Promise<Outcome> {
    const expectedMode = this.hepaid.isTestMode ? 'Test' : 'Live';
    if (event.mode && event.mode !== expectedMode) {
      this.logger.warn(`Ignoring ${event.mode} event ${event.id} on a ${expectedMode} server`);
      return 'IGNORED';
    }

    switch (event.type) {
      case 'virtual_account.credited':
        return this.onVirtualAccountCredited(event.data);
      case 'payment.succeeded':
        return this.onPaymentSucceeded(event.data);
      case 'transfer.succeeded':
      case 'transfer.failed':
      case 'transfer.reversed':
        return this.onTransferUpdate(event.data);
      default:
        // ping, wallet.credited (our own savings moves), subscriptions, refunds…
        return 'IGNORED';
    }
  }

  /** Salary (or any bank transfer) landed in a user's dedicated account. */
  private async onVirtualAccountCredited(data: {
    transaction: HePaidTransaction;
    virtualAccount: { id: string; reference: string };
  }) {
    const tx = data?.transaction;
    const va = data?.virtualAccount;
    if (!tx || !va) return 'IGNORED';
    if (['Failed', 'Abandoned', 'Pending'].includes(tx.status)) return 'IGNORED';

    const account = await this.prisma.salaryAccount.findFirst({
      where: {
        OR: [
          { providerReference: va.reference },
          { providerAccountId: va.id },
          ...(tx.virtualAccountId ? [{ providerAccountId: tx.virtualAccountId }] : []),
        ],
      },
    });
    if (!account) {
      this.logger.warn(`virtual_account.credited for unknown account ${va.reference}`);
      return 'IGNORED';
    }
    const { gross, fee, net } = netFromHePaidTransaction(tx);
    await this.payIns.record({
      userId: account.userId,
      salaryAccountId: account.id,
      source: PayInSource.VIRTUAL_ACCOUNT,
      providerReference: tx.reference,
      providerTransactionId: tx.id,
      grossAmount: gross,
      fee,
      amount: net,
      sender: { name: tx.sender?.accountName, accountNumber: tx.sender?.accountNumber, bankCode: tx.sender?.bankCode },
    });
    return 'PROCESSED';
  }

  /** A sandbox test pay-in (hosted checkout) was paid. */
  private async onPaymentSucceeded(data: HePaidTransaction | { transaction: HePaidTransaction }) {
    const tx =
      'transaction' in (data ?? {})
        ? (data as { transaction: HePaidTransaction }).transaction
        : (data as HePaidTransaction);
    if (!tx || tx.status !== 'Succeeded') return 'IGNORED';
    if (tx.metadata?.purpose !== TEST_PAYIN_PURPOSE || !tx.metadata.userId) return 'IGNORED';

    const account = await this.prisma.salaryAccount.findUnique({ where: { userId: tx.metadata.userId } });
    if (!account) return 'IGNORED';
    const { gross, fee, net } = netFromHePaidTransaction(tx);
    await this.payIns.record({
      userId: account.userId,
      salaryAccountId: account.id,
      source: PayInSource.TEST_CHECKOUT,
      providerReference: tx.reference,
      providerTransactionId: tx.id,
      grossAmount: gross,
      fee,
      amount: net,
    });
    return 'PROCESSED';
  }

  private async onTransferUpdate(data: HePaidTransfer | { transfer: HePaidTransfer }) {
    const transfer =
      'transfer' in (data ?? {}) ? (data as { transfer: HePaidTransfer }).transfer : (data as HePaidTransfer);
    if (!transfer?.reference) return 'IGNORED';
    const known = await this.transfers.handleProviderUpdate({
      reference: transfer.reference,
      status: transfer.status,
      failureReason: transfer.failureReason,
      providerId: transfer.id,
      fee: transfer.fee,
    });
    return known ? 'PROCESSED' : 'IGNORED';
  }
}
