import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { AllocationType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { planSplit, SplitPlan } from '../split-engine/split-engine';
import { CreateAllocationDto } from './dto/create-allocation.dto/create-allocation.dto';

@Injectable()
export class AllocationsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateAllocationDto) {
    if (!!dto.walletId === !!dto.beneficiaryId) {
      throw new BadRequestException('Provide exactly one of walletId or beneficiaryId.');
    }
    const value = BigInt(dto.value);
    if (dto.type === AllocationType.PERCENTAGE && value > 10000n) {
      throw new BadRequestException('A percentage rule cannot exceed 10000 basis points (100%).');
    }

    // The destination must belong to the signed-in user.
    if (dto.walletId) {
      const wallet = await this.prisma.wallet.findFirst({ where: { id: dto.walletId, userId } });
      if (!wallet) throw new BadRequestException('Wallet not found for this user.');
    } else {
      const beneficiary = await this.prisma.beneficiary.findFirst({
        where: { id: dto.beneficiaryId, userId },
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

    // All active percentage rules together may not exceed 100%.
    if (dto.type === AllocationType.PERCENTAGE) {
      const existing = await this.prisma.allocationRule.findMany({
        where: { userId, isActive: true, type: AllocationType.PERCENTAGE },
        select: { value: true },
      });
      const total = existing.reduce((sum, r) => sum + r.value, 0n) + value;
      if (total > 10000n) {
        throw new BadRequestException('Active percentage rules would exceed 100% in total.');
      }
    }

    return this.prisma.allocationRule.create({
      data: {
        userId,
        walletId: dto.walletId,
        beneficiaryId: dto.beneficiaryId,
        type: dto.type,
        value,
        priority: dto.priority,
      },
    });
  }

  findAll(userId: string) {
    return this.prisma.allocationRule.findMany({
      where: { userId },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Dry run: what would these active rules do to a salary of `salaryKobo`? */
  async preview(userId: string, salaryKobo: bigint): Promise<SplitPlan> {
    const rules = await this.prisma.allocationRule.findMany({
      where: { userId, isActive: true },
    });
    return planSplit(salaryKobo, rules);
  }
}
