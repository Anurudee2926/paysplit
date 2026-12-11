import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { maskAccountNumber } from '../common/pii';
import { LedgerAccount, LedgerService } from '../ledger/ledger.service';
import { LimitsService } from '../limits/limits.service';
import { HePaidClient, HePaidError } from '../payments/hepaid.client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBeneficiaryDto, UpdateBeneficiaryDto } from './dto/beneficiary.dto';

@Injectable()
export class BeneficiariesService {
  private readonly logger = new Logger(BeneficiariesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hepaid: HePaidClient,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly audit: AuditService,
  ) {}

  async create(userId: string, dto: CreateBeneficiaryDto) {
    const limits = await this.limits.forUser(userId);
    const count = await this.prisma.beneficiary.count({ where: { userId, deletedAt: null } });
    if (count >= limits.maxBeneficiaries) {
      throw new ForbiddenException(
        `Your tier allows at most ${limits.maxBeneficiaries} beneficiaries.${limits.canDisburse ? '' : ' Verify your identity to unlock more.'}`,
      );
    }
    const duplicate = await this.prisma.beneficiary.findFirst({
      where: { userId, bankCode: dto.bankCode, accountNumber: dto.accountNumber, deletedAt: null },
    });
    if (duplicate) throw new ConflictException('You already saved this bank account.');

    // Name enquiry: transfers fail unless the name matches the bank's record exactly.
    let accountName = dto.accountName;
    let bankName = dto.bankName ?? null;
    let verified = false;
    try {
      const resolved = await this.hepaid.resolveAccount(dto.bankCode, dto.accountNumber);
      accountName = resolved.accountName;
      bankName = resolved.bankName ?? bankName;
      verified = true;
    } catch (err) {
      if (err instanceof HePaidError && err.code === 'invalid_recipient') {
        throw new BadRequestException('No bank account matches that bank code and account number.');
      }
      this.logger.warn(`Name enquiry unavailable (${(err as Error).message}); saving unverified beneficiary.`);
    }
    if (!accountName) {
      throw new BadRequestException('Could not confirm the account name with the bank. Please provide accountName.');
    }

    const beneficiary = await this.prisma.beneficiary.create({
      data: {
        userId,
        accountName,
        accountNumber: dto.accountNumber,
        bankCode: dto.bankCode,
        bankName,
        nickname: dto.nickname,
        verified,
      },
    });
    await this.audit.record({
      userId,
      action: AuditAction.BENEFICIARY_CREATED,
      entityType: 'beneficiary',
      entityId: beneficiary.id,
      metadata: { bankCode: dto.bankCode, accountNumber: maskAccountNumber(dto.accountNumber), verified },
    });
    return beneficiary;
  }

  async findAll(userId: string) {
    const list = await this.prisma.beneficiary.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: { allocationRules: { select: { id: true, type: true, value: true, priority: true, isActive: true } } },
    });
    return list.map(({ allocationRules, ...b }) => ({ ...b, rule: allocationRules[0] ?? null }));
  }

  async findOne(userId: string, id: string) {
    const found = await this.prisma.beneficiary.findFirst({
      where: { id, userId, deletedAt: null },
      include: { allocationRules: { select: { id: true, type: true, value: true, priority: true, isActive: true } } },
    });
    if (!found) throw new NotFoundException('Beneficiary not found.');
    const { allocationRules, ...b } = found;
    return {
      ...b,
      rule: allocationRules[0] ?? null,
      totalPaid: await this.ledger.getBalance(LedgerAccount.BENEFICIARY, id),
    };
  }

  async update(userId: string, id: string, dto: UpdateBeneficiaryDto) {
    await this.getOwned(userId, id);
    const updated = await this.prisma.beneficiary.update({ where: { id }, data: { nickname: dto.nickname } });
    await this.audit.record({
      userId,
      action: AuditAction.BENEFICIARY_UPDATED,
      entityType: 'beneficiary',
      entityId: id,
      metadata: { nickname: dto.nickname },
    });
    return updated;
  }

  /** Soft delete: history (transfers, receipts) keeps pointing at it; its split rule is removed. */
  async remove(userId: string, id: string) {
    await this.getOwned(userId, id);
    await this.prisma.$transaction([
      this.prisma.allocationRule.deleteMany({ where: { beneficiaryId: id, userId } }),
      this.prisma.beneficiary.update({ where: { id }, data: { deletedAt: new Date() } }),
    ]);
    await this.audit.record({
      userId,
      action: AuditAction.BENEFICIARY_DELETED,
      entityType: 'beneficiary',
      entityId: id,
    });
    return { deleted: true };
  }

  private async getOwned(userId: string, id: string) {
    const b = await this.prisma.beneficiary.findFirst({ where: { id, userId, deletedAt: null } });
    if (!b) throw new NotFoundException('Beneficiary not found.');
    return b;
  }
}
