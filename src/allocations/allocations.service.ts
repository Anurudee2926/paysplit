import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AllocationType } from '../generated/prisma/client';

@Injectable()
export class AllocationsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    userId: string,
    data: {
      walletId?: string;
      beneficiaryId?: string;
      type: AllocationType;
      value: string;
      priority: number;
    },
  ) {
    // A rule must have exactly one destination.
    if (!!data.walletId === !!data.beneficiaryId) {
      throw new BadRequestException(
        'Provide either a wallet or a beneficiary, not both.',
      );
    }

    if (BigInt(data.value) <= 0n) {
      throw new BadRequestException('Allocation value must be positive.');
    }

    if (!Number.isInteger(data.priority) || data.priority < 1) {
      throw new BadRequestException('Priority must be a positive integer.');
    }

    if (data.type === AllocationType.PERCENTAGE &&
        BigInt(data.value) > 10000n) {
      throw new BadRequestException('Percentage cannot exceed 100%.');
    }

    if (data.walletId) {
      const wallet = await this.prisma.wallet.findFirst({
        where: { id: data.walletId, userId },
      });

      if (!wallet) {
        throw new BadRequestException('Wallet not found for this user.');
      }
    }

    if (data.beneficiaryId) {
      const beneficiary = await this.prisma.beneficiary.findFirst({
        where: { id: data.beneficiaryId, userId },
      });

      if (!beneficiary) {
        throw new BadRequestException('Beneficiary not found for this user.');
      }
    }

    return this.prisma.allocationRule.create({
      data: {
        userId,
        walletId: data.walletId,
        beneficiaryId: data.beneficiaryId,
        type: data.type,
        value: BigInt(data.value),
        priority: data.priority,
      },
    });
  }

  async findAll(userId: string) {
    return this.prisma.allocationRule.findMany({
      where: { userId },
      orderBy: { priority: 'asc' },
    });
  }
    calculateAllocations(
    salaryAmount: bigint,
    rules: {
      id: string;
      type: AllocationType;
      value: bigint;
      priority: number;
    }[],
  ) {
    if (salaryAmount <= 0n) {
      throw new BadRequestException('Salary must be greater than zero.');
    }

    let remaining = salaryAmount;

    const results = [...rules]
      .sort((a, b) => a.priority - b.priority)
      .map((rule) => {
        const amount =
          rule.type === AllocationType.FIXED
            ? rule.value
            : (remaining * rule.value) / 10000n;

        if (amount > remaining) {
          throw new BadRequestException(
            `Insufficient salary for allocation rule ${rule.id}.`,
          );
        }

        remaining -= amount;

        return {
          ruleId: rule.id,
          amount,
        };
      });

    return {
      allocations: results,
      unallocatedAmount: remaining,
    };
  }
}