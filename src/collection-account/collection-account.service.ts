import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { AuditAction, AuditService } from '../audit/audit.service';
import { maskIdentifier, safeEqual } from '../common/pii';
import { AccountStatus, IdentityType, KycStatus, PayInSource, SalaryAccount } from '../generated/prisma/client';
import { KycService } from '../kyc/kyc.service';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { HePaidClient, HePaidError } from '../payments/hepaid.client';
import type { HePaidVirtualAccount, HePaidWallet } from '../payments/hepaid.types';
import { toHttpError } from '../payments/provider-errors';
import { PrismaService } from '../prisma/prisma.service';
import { PayInsService, netFromHePaidTransaction } from './payins.service';

export const TEST_PAYIN_PURPOSE = 'paysplit_test_payin';

const vaStatus = (s: HePaidVirtualAccount['status'] | HePaidWallet['status']): AccountStatus =>
  s === 'Active'
    ? AccountStatus.ACTIVE
    : s === 'Deallocated' || s === 'Closed'
      ? AccountStatus.SUSPENDED
      : AccountStatus.PENDING;

/**
 * The user's dedicated collection account:
 *  - a HePaid VIRTUAL ACCOUNT (a real NUBAN) that receives salary, and
 *  - a HePaid customer WALLET used as the "savings vault" that holds every
 *    savings pocket. Savings moves are real provider movements into it.
 * Splits are funded from the collection balance only — never by debiting the
 * user's external bank account.
 */
@Injectable()
export class CollectionAccountService {
  private readonly logger = new Logger(CollectionAccountService.name);
  private readonly simulationEnabled: boolean;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly hepaid: HePaidClient,
    private readonly ledger: LedgerService,
    private readonly kyc: KycService,
    private readonly payIns: PayInsService,
    private readonly audit: AuditService,
  ) {
    this.simulationEnabled = config.get<string>('ENABLE_PAYIN_SIMULATION') === 'true';
  }

  async get(userId: string) {
    let account = await this.prisma.salaryAccount.findUnique({ where: { userId } });
    if (!account) throw new NotFoundException('No collection account yet. Create one with POST /collection-account.');
    account = await this.refreshPending(account);
    return this.view(account);
  }

  private async bindIdentity(userId: string, idType: IdentityType, idNumber: string, idHash: string) {
    const owner = await this.prisma.user.findFirst({
      where: { identityNumberHash: idHash, id: { not: userId } },
      select: { id: true },
    });
    if (owner) throw new ConflictException('This identity is already linked to another PaySplit account.');
    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: { identityType: idType, identityNumberMasked: maskIdentifier(idNumber), identityNumberHash: idHash },
      });
    } catch (err) {
      // Two requests at the same moment: the unique index lets only one of them win.
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('This identity is already linked to another PaySplit account.');
      }
      throw err;
    }
  }

  /** Creates (or finishes creating) the virtual account and the savings vault. Safe to call again. */
  async provision(userId: string, idType: IdentityType, idNumber: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus !== KycStatus.VERIFIED) {
      throw new ForbiddenException('Verify your identity (KYC) before opening a collection account.');
    }
    if (user.identityType && user.identityType !== idType) {
      throw new BadRequestException(`Use the ${user.identityType} you verified with.`);
    }
    const idHash = this.kyc.hashIdentity(idNumber);
    if (user.identityNumberHash && !safeEqual(idHash, user.identityNumberHash)) {
      throw new BadRequestException('This is not the identity number you verified with.');
    }
    if (!user.identityNumberHash) {
      // Verified with a document that has no BVN/NIN on it (e.g. a passport): the first
      // number used here is locked to this user, and cannot be one already used elsewhere.
      await this.bindIdentity(userId, idType, idNumber, idHash);
    }

    let account = await this.prisma.salaryAccount.upsert({
      where: { userId },
      create: { userId, providerReference: `ps_va_${userId}`, savingsVaultReference: `ps_vault_${userId}` },
      update: {},
    });

    const name = `${user.firstName} ${user.lastName}`.trim() || null;
    const customer = { email: user.email, name, externalId: userId };
    const identity = { type: idType === IdentityType.BVN ? ('Bvn' as const) : ('Nin' as const), number: idNumber };
    let lastError: unknown;

    if (account.status !== AccountStatus.ACTIVE) {
      try {
        const va = await this.createOrFetchVirtualAccount(account.providerReference!, customer, identity, name);
        account = await this.applyVirtualAccount(account.id, va);
      } catch (err) {
        lastError = err;
        account = await this.prisma.salaryAccount.update({
          where: { id: account.id },
          data: { failureReason: (err as Error).message.slice(0, 300) },
        });
      }
    }

    if (account.savingsVaultStatus !== AccountStatus.ACTIVE) {
      try {
        const wallet = await this.createOrFetchVault(account.savingsVaultReference!, customer, identity, name);
        account = await this.prisma.salaryAccount.update({
          where: { id: account.id },
          data: {
            savingsVaultId: wallet.id,
            savingsVaultStatus: vaStatus(wallet.status),
            savingsVaultFailureReason: wallet.failureReason,
          },
        });
      } catch (err) {
        lastError ??= err;
        account = await this.prisma.salaryAccount.update({
          where: { id: account.id },
          data: { savingsVaultFailureReason: (err as Error).message.slice(0, 300) },
        });
      }
    }

    await this.audit.record({
      userId,
      action: AuditAction.COLLECTION_ACCOUNT_PROVISIONED,
      entityType: 'collection_account',
      entityId: account.id,
      metadata: { status: account.status, savingsVaultStatus: account.savingsVaultStatus, idType },
    });
    if (lastError && account.status !== AccountStatus.ACTIVE) {
      this.logger.warn(`Provisioning incomplete for ${userId}: ${(lastError as Error).message}`);
    }
    return this.view(account);
  }

  // ---------- Test pay-ins (sandbox only) ----------

  /**
   * Creates a HePaid TEST checkout for `amount`. Paying it with the sandbox
   * test card sends a signed `payment.succeeded` webhook, which credits the
   * collection account and triggers the split — the same path as real salary.
   */
  async createTestPayIn(userId: string, amount: bigint, callbackUrl?: string) {
    if (!this.hepaid.isTestMode) throw new ForbiddenException('Test pay-ins are only available with a test key.');
    await this.requireAccount(userId);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const reference = `ps_tpi_${randomUUID()}`;
    try {
      const tx = await this.hepaid.createTransaction(
        {
          reference,
          amount: Number(amount),
          customer: { email: user.email, name: `${user.firstName} ${user.lastName}`.trim() || null },
          description: 'PaySplit test salary pay-in',
          callbackUrl: callbackUrl ?? null,
          metadata: { userId, purpose: TEST_PAYIN_PURPOSE },
          feeBearer: 'Customer',
        },
        `create-${reference}`,
      );
      await this.audit.record({
        userId,
        action: AuditAction.TEST_PAYIN_CREATED,
        entityType: 'pay_in',
        entityId: reference,
        metadata: { amount: amount.toString() },
      });
      return { reference, amount, checkoutUrl: tx.checkoutUrl, status: tx.status };
    } catch (err) {
      throw toHttpError(err);
    }
  }

  /** Confirms a test checkout with HePaid (use when webhooks cannot reach you, e.g. local dev). */
  async verifyTestPayIn(userId: string, reference: string) {
    const account = await this.requireAccount(userId);
    let tx;
    try {
      tx = await this.hepaid.verifyTransaction(reference);
    } catch (err) {
      throw toHttpError(err);
    }
    if (tx.metadata?.userId !== userId || tx.metadata?.purpose !== TEST_PAYIN_PURPOSE) {
      throw new NotFoundException('Test pay-in not found.');
    }
    if (tx.status !== 'Succeeded') return { status: tx.status, payIn: null };
    const { gross, fee, net } = netFromHePaidTransaction(tx);
    const result = await this.payIns.record({
      userId,
      salaryAccountId: account.id,
      source: PayInSource.TEST_CHECKOUT,
      providerReference: tx.reference,
      providerTransactionId: tx.id,
      grossAmount: gross,
      fee,
      amount: net,
    });
    return { status: tx.status, payIn: result.payIn };
  }

  /** DEVELOPMENT ONLY (ENABLE_PAYIN_SIMULATION=true): credit the ledger without the provider. */
  async simulatePayIn(userId: string, amount: bigint) {
    if (!this.simulationEnabled) throw new NotFoundException();
    const account = await this.requireAccount(userId);
    const result = await this.payIns.record({
      userId,
      salaryAccountId: account.id,
      source: PayInSource.SIMULATED,
      providerReference: `sim_${randomUUID()}`,
      grossAmount: amount,
      fee: 0n,
      amount,
      sender: { name: 'Simulated employer' },
    });
    return result.payIn;
  }

  // ---------- helpers ----------

  private async requireAccount(userId: string) {
    const account = await this.prisma.salaryAccount.findUnique({ where: { userId } });
    if (!account) throw new ConflictException('Create your collection account first (POST /collection-account).');
    return account;
  }

  private async createOrFetchVirtualAccount(
    reference: string,
    customer: { email: string; name: string | null; externalId: string },
    identity: { type: 'Bvn' | 'Nin'; number: string },
    accountName: string | null,
  ) {
    try {
      return await this.hepaid.createVirtualAccount(
        { reference, customer, identity, accountName, metadata: { userId: customer.externalId } },
        `va-${reference}-${randomUUID()}`,
      );
    } catch (err) {
      if (err instanceof HePaidError && err.code === 'duplicate_reference')
        return this.hepaid.getVirtualAccount(reference);
      throw err;
    }
  }

  private async createOrFetchVault(
    reference: string,
    customer: { email: string; name: string | null; externalId: string },
    identity: { type: 'Bvn' | 'Nin'; number: string },
    accountName: string | null,
  ) {
    try {
      return await this.hepaid.createWallet(
        {
          reference,
          customer,
          identity,
          accountName,
          metadata: { userId: customer.externalId, purpose: 'savings_vault' },
        },
        `vault-${reference}-${randomUUID()}`,
      );
    } catch (err) {
      if (err instanceof HePaidError && (err.code === 'duplicate_reference' || err.code === 'customer_has_wallet')) {
        return this.hepaid.getWallet(reference);
      }
      throw err;
    }
  }

  private async applyVirtualAccount(id: string, va: HePaidVirtualAccount) {
    const bank = va.accounts?.[0];
    return this.prisma.salaryAccount.update({
      where: { id },
      data: {
        providerAccountId: va.id,
        virtualAccountNumber: bank?.accountNumber ?? null,
        accountName: bank?.accountName ?? va.accountName,
        bankName: bank?.bankName ?? null,
        bankCode: bank?.bankCode ?? null,
        status: vaStatus(va.status),
        failureReason: va.failureReason,
      },
    });
  }

  /** Pending accounts may become active a little later; check when the user looks. */
  private async refreshPending(account: SalaryAccount) {
    if (!this.hepaid.configured) return account;
    try {
      if (account.status === AccountStatus.PENDING && account.providerAccountId && account.providerReference) {
        account = await this.applyVirtualAccount(
          account.id,
          await this.hepaid.getVirtualAccount(account.providerReference),
        );
      }
      if (
        account.savingsVaultStatus === AccountStatus.PENDING &&
        account.savingsVaultId &&
        account.savingsVaultReference
      ) {
        const w = await this.hepaid.getWallet(account.savingsVaultReference);
        account = await this.prisma.salaryAccount.update({
          where: { id: account.id },
          data: { savingsVaultStatus: vaStatus(w.status), savingsVaultFailureReason: w.failureReason },
        });
      }
    } catch (err) {
      this.logger.debug(`Refresh of pending account failed: ${(err as Error).message}`);
    }
    return account;
  }

  private async view(account: SalaryAccount) {
    const balance = await this.ledger.getAvailableBalance(LedgerAccount.COLLECTION, account.id);
    return {
      id: account.id,
      status: account.status,
      accountNumber: account.virtualAccountNumber,
      accountName: account.accountName,
      bankName: account.bankName,
      bankCode: account.bankCode,
      currency: account.currency,
      failureReason: account.failureReason,
      savingsVault: {
        status: account.savingsVaultStatus,
        reference: account.savingsVaultReference,
        failureReason: account.savingsVaultFailureReason,
      },
      balance,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }
}
