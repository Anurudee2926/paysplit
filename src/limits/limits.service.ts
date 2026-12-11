import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KycStatus, TransferKind, TransferStatus } from '../generated/prisma/client';
import { startOfLagosDay } from '../common/lagos-time';
import type { Db } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';

export interface TierLimits {
  tier: 'TIER_0_UNVERIFIED' | 'TIER_1_VERIFIED';
  /** Can money leave the collection account at all? */
  canDisburse: boolean;
  maxWallets: number;
  maxBeneficiaries: number;
  maxActiveRules: number;
  /** Largest single bank transfer, in kobo. */
  maxPerTransfer: bigint;
  /** Total bank transfers per Lagos calendar day, in kobo. */
  dailyOutflow: bigint;
}

/** Smallest transfer/credit HePaid accepts (₦1.00). */
export const PROVIDER_MIN_AMOUNT = 100n;

/**
 * Tiered limits. Unverified users can set things up (a few wallets,
 * beneficiaries and rules) but cannot move money out. Verified users get
 * higher limits. Verified limits can be tuned with environment variables.
 */
@Injectable()
export class LimitsService {
  private readonly verified: TierLimits;
  private readonly unverified: TierLimits = {
    tier: 'TIER_0_UNVERIFIED',
    canDisburse: false,
    maxWallets: 3,
    maxBeneficiaries: 3,
    maxActiveRules: 5,
    maxPerTransfer: 0n,
    dailyOutflow: 0n,
  };

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const kobo = (key: string, fallback: bigint) => {
      const v = config.get<string>(key);
      return v && /^\d{1,18}$/.test(v) ? BigInt(v) : fallback;
    };
    this.verified = {
      tier: 'TIER_1_VERIFIED',
      canDisburse: true,
      maxWallets: 20,
      maxBeneficiaries: 50,
      maxActiveRules: 30,
      maxPerTransfer: kobo('LIMIT_MAX_PER_TRANSFER_KOBO', 500_000_000n), // ₦5,000,000
      dailyOutflow: kobo('LIMIT_DAILY_OUTFLOW_KOBO', 2_000_000_000n), // ₦20,000,000
    };
  }

  forStatus(status: KycStatus): TierLimits {
    return status === KycStatus.VERIFIED ? this.verified : this.unverified;
  }

  async forUser(userId: string, db: Db = this.prisma): Promise<TierLimits> {
    const user = await db.user.findUnique({ where: { id: userId }, select: { kycStatus: true } });
    return this.forStatus(user?.kycStatus ?? KycStatus.PENDING);
  }

  /** Bank transfers already committed today (pending, in flight or paid). */
  async outflowToday(userId: string, db: Db = this.prisma): Promise<bigint> {
    const agg = await db.transfer.aggregate({
      where: {
        userId,
        kind: TransferKind.BANK_TRANSFER,
        status: { in: [TransferStatus.PENDING, TransferStatus.SUBMITTED, TransferStatus.SUCCEEDED] },
        createdAt: { gte: startOfLagosDay(new Date()) },
      },
      _sum: { amount: true },
    });
    return agg._sum.amount ?? 0n;
  }

  /** Limits + today's usage, for GET /users/me/limits. */
  async summary(userId: string) {
    const limits = await this.forUser(userId);
    const [wallets, beneficiaries, rules, used] = await Promise.all([
      this.prisma.wallet.count({ where: { userId, deletedAt: null } }),
      this.prisma.beneficiary.count({ where: { userId, deletedAt: null } }),
      this.prisma.allocationRule.count({ where: { userId, isActive: true } }),
      this.outflowToday(userId),
    ]);
    return {
      ...limits,
      usage: {
        wallets,
        beneficiaries,
        activeRules: rules,
        outflowToday: used,
        outflowRemainingToday: limits.dailyOutflow > used ? limits.dailyOutflow - used : 0n,
      },
    };
  }
}
