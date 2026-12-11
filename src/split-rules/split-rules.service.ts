import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { AllocationType } from '../generated/prisma/client';
import { LimitsService, PROVIDER_MIN_AMOUNT } from '../limits/limits.service';
import { PrismaService } from '../prisma/prisma.service';
import { planSplit } from '../split-engine/split-engine';
import { CreateSplitRuleDto, UpdateSplitRuleDto } from './dto/split-rule.dto';

const MAX_BASIS_POINTS = 10_000n;

/** Includes a rule's destination with just the fields the UI needs. */
const WITH_DESTINATION = {
  wallet: { select: { id: true, name: true } },
  beneficiary: { select: { id: true, nickname: true, accountName: true, bankName: true } },
} as const;

/** CRUD for split rules ("send X or Y% to this wallet/beneficiary"). */
@Injectable()
export class SplitRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: LimitsService,
    private readonly audit: AuditService,
  ) {}

  async create(userId: string, dto: CreateSplitRuleDto) {
    if (!!dto.walletId === !!dto.beneficiaryId) {
      throw new BadRequestException('Provide exactly one of walletId or beneficiaryId.');
    }
    const value = BigInt(dto.value);
    this.assertValue(dto.type, value);

    // The destination must belong to the signed-in user (and not be deleted).
    if (dto.walletId) {
      const wallet = await this.prisma.wallet.findFirst({ where: { id: dto.walletId, userId, deletedAt: null } });
      if (!wallet) throw new BadRequestException('Wallet not found for this user.');
    } else {
      const beneficiary = await this.prisma.beneficiary.findFirst({
        where: { id: dto.beneficiaryId, userId, deletedAt: null },
      });
      if (!beneficiary) throw new BadRequestException('Beneficiary not found for this user.');
    }

    // One rule per destination (also enforced by a unique index).
    const duplicate = await this.prisma.allocationRule.findFirst({
      where: dto.walletId ? { walletId: dto.walletId } : { beneficiaryId: dto.beneficiaryId },
    });
    if (duplicate) {
      throw new ConflictException('This destination already has a rule; update that rule instead.');
    }

    const limits = await this.limits.forUser(userId);
    const activeCount = await this.prisma.allocationRule.count({ where: { userId, isActive: true } });
    if (activeCount >= limits.maxActiveRules) {
      throw new ForbiddenException(`Your tier allows at most ${limits.maxActiveRules} active rules.`);
    }

    if (dto.type === AllocationType.PERCENTAGE) await this.assertPercentTotal(userId, value);

    const rule = await this.prisma.allocationRule.create({
      data: {
        userId,
        walletId: dto.walletId,
        beneficiaryId: dto.beneficiaryId,
        type: dto.type,
        value,
        priority: dto.priority,
      },
      include: WITH_DESTINATION,
    });
    await this.audit.record({
      userId,
      action: AuditAction.RULE_CREATED,
      entityType: 'split_rule',
      entityId: rule.id,
      metadata: { type: rule.type, value: rule.value.toString(), priority: rule.priority },
    });
    return rule;
  }

  findAll(userId: string) {
    return this.prisma.allocationRule.findMany({
      where: { userId },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      include: WITH_DESTINATION,
    });
  }

  async findOne(userId: string, id: string) {
    const rule = await this.prisma.allocationRule.findFirst({ where: { id, userId }, include: WITH_DESTINATION });
    if (!rule) throw new NotFoundException('Split rule not found.');
    return rule;
  }

  async update(userId: string, id: string, dto: UpdateSplitRuleDto) {
    const current = await this.findOne(userId, id);
    const type = dto.type ?? current.type;
    const value = dto.value !== undefined ? BigInt(dto.value) : current.value;
    const isActive = dto.isActive ?? current.isActive;
    this.assertValue(type, value);

    if (isActive && !current.isActive) {
      const limits = await this.limits.forUser(userId);
      const activeCount = await this.prisma.allocationRule.count({ where: { userId, isActive: true } });
      if (activeCount >= limits.maxActiveRules) {
        throw new ForbiddenException(`Your tier allows at most ${limits.maxActiveRules} active rules.`);
      }
    }
    if (isActive && type === AllocationType.PERCENTAGE) await this.assertPercentTotal(userId, value, id);

    const rule = await this.prisma.allocationRule.update({
      where: { id },
      data: { type, value, priority: dto.priority, isActive },
      include: WITH_DESTINATION,
    });
    await this.audit.record({
      userId,
      action: AuditAction.RULE_UPDATED,
      entityType: 'split_rule',
      entityId: id,
      metadata: { type, value: value.toString(), priority: rule.priority, isActive },
    });
    return rule;
  }

  async remove(userId: string, id: string) {
    await this.findOne(userId, id);
    await this.prisma.allocationRule.delete({ where: { id } });
    await this.audit.record({ userId, action: AuditAction.RULE_DELETED, entityType: 'split_rule', entityId: id });
    return { deleted: true };
  }

  /** Dry run: what would the active rules do to `amount`? Nothing is moved or recorded. */
  async preview(userId: string, amount: bigint) {
    const rules = await this.prisma.allocationRule.findMany({
      where: { userId, isActive: true },
      include: WITH_DESTINATION,
    });
    const limits = await this.limits.forUser(userId);
    const plan = planSplit(
      amount,
      rules.map((r) => ({ ...r, isOutflow: !!r.beneficiaryId })),
      {
        minPerItem: PROVIDER_MIN_AMOUNT,
        ...(limits.canDisburse ? { maxPerOutflow: limits.maxPerTransfer } : {}),
      },
    );
    const byId = new Map(rules.map((r) => [r.id, r]));
    return {
      ...plan,
      canDisburse: limits.canDisburse,
      items: plan.items.map((item) => {
        const r = byId.get(item.ruleId)!;
        return {
          ...item,
          type: r.type,
          value: r.value,
          priority: r.priority,
          destinationType: r.walletId ? 'WALLET' : 'BENEFICIARY',
          destinationName: r.wallet?.name ?? r.beneficiary?.nickname ?? r.beneficiary?.accountName,
        };
      }),
    };
  }

  private assertValue(type: AllocationType, value: bigint) {
    if (type === AllocationType.PERCENTAGE && value > MAX_BASIS_POINTS) {
      throw new BadRequestException('A percentage rule cannot exceed 10000 basis points (100%).');
    }
    if (type === AllocationType.FIXED && value < PROVIDER_MIN_AMOUNT) {
      throw new BadRequestException('A fixed rule must be at least 100 kobo (₦1).');
    }
  }

  /** All active percentage rules together may not exceed 100%. */
  private async assertPercentTotal(userId: string, value: bigint, excludeId?: string) {
    const existing = await this.prisma.allocationRule.findMany({
      where: {
        userId,
        isActive: true,
        type: AllocationType.PERCENTAGE,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { value: true },
    });
    const total = existing.reduce((sum, r) => sum + r.value, 0n) + value;
    if (total > MAX_BASIS_POINTS) {
      throw new BadRequestException('Active percentage rules would exceed 100% in total.');
    }
  }
}
