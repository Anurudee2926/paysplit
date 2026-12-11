import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { TransferStatus } from '../generated/prisma/client';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { LimitsService } from '../limits/limits.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWalletDto, UpdateWalletDto } from './dto/wallet.dto';

/** Savings pockets. Balances are read from the ledger, never stored on the wallet. */
@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly audit: AuditService,
  ) {}

  async create(userId: string, dto: CreateWalletDto) {
    const limits = await this.limits.forUser(userId);
    const count = await this.prisma.wallet.count({ where: { userId, deletedAt: null } });
    if (count >= limits.maxWallets) {
      throw new ForbiddenException(
        `Your tier allows at most ${limits.maxWallets} wallets.${limits.canDisburse ? '' : ' Verify your identity to unlock more.'}`,
      );
    }
    const wallet = await this.prisma.wallet.create({
      data: { userId, name: dto.name, currency: dto.currency ?? 'NGN' },
    });
    await this.audit.record({
      userId,
      action: AuditAction.WALLET_CREATED,
      entityType: 'wallet',
      entityId: wallet.id,
      metadata: { name: wallet.name },
    });
    return { ...wallet, balance: 0n };
  }

  async findAll(userId: string) {
    const wallets = await this.prisma.wallet.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: { allocationRules: { select: { id: true, type: true, value: true, priority: true, isActive: true } } },
    });
    return Promise.all(
      wallets.map(async ({ allocationRules, ...w }) => ({
        ...w,
        rule: allocationRules[0] ?? null,
        balance: await this.ledger.getBalance(LedgerAccount.WALLET, w.id),
      })),
    );
  }

  async findOne(userId: string, id: string) {
    const found = await this.prisma.wallet.findFirst({
      where: { id, userId, deletedAt: null },
      include: { allocationRules: { select: { id: true, type: true, value: true, priority: true, isActive: true } } },
    });
    if (!found) throw new NotFoundException('Wallet not found.');
    const { allocationRules, ...wallet } = found;
    return {
      ...wallet,
      rule: allocationRules[0] ?? null,
      balance: await this.ledger.getBalance(LedgerAccount.WALLET, id),
    };
  }

  async update(userId: string, id: string, dto: UpdateWalletDto) {
    await this.getOwned(userId, id);
    const wallet = await this.prisma.wallet.update({ where: { id }, data: { name: dto.name } });
    await this.audit.record({
      userId,
      action: AuditAction.WALLET_UPDATED,
      entityType: 'wallet',
      entityId: id,
      metadata: { name: dto.name },
    });
    return wallet;
  }

  /**
   * Soft delete. Refused while the wallet still holds money or has money on
   * its way in, so savings can never silently disappear.
   */
  async remove(userId: string, id: string) {
    await this.getOwned(userId, id);
    const balance = await this.ledger.getBalance(LedgerAccount.WALLET, id);
    if (balance !== 0n) {
      throw new ConflictException('This wallet still holds money and cannot be deleted.');
    }
    const inFlight = await this.prisma.transfer.count({
      where: { walletId: id, status: { in: [TransferStatus.PENDING, TransferStatus.SUBMITTED] } },
    });
    if (inFlight) throw new ConflictException('Money is on its way into this wallet. Try again shortly.');

    await this.prisma.$transaction([
      this.prisma.allocationRule.deleteMany({ where: { walletId: id, userId } }),
      this.prisma.wallet.update({ where: { id }, data: { deletedAt: new Date() } }),
    ]);
    await this.audit.record({ userId, action: AuditAction.WALLET_DELETED, entityType: 'wallet', entityId: id });
    return { deleted: true };
  }

  /** Loads a wallet only if it belongs to this user (otherwise 404 — we never reveal other users' ids). */
  private async getOwned(userId: string, id: string) {
    const wallet = await this.prisma.wallet.findFirst({ where: { id, userId, deletedAt: null } });
    if (!wallet) throw new NotFoundException('Wallet not found.');
    return wallet;
  }
}
