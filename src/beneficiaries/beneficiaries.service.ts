import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class BeneficiariesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    userId: string,
    data: {
      accountName: string;
      accountNumber: string;
      bankCode: string;
      bankName: string;
    },
  ) {
    if (
      !data.accountName?.trim() ||
      !data.accountNumber?.trim() ||
      !data.bankCode?.trim() ||
      !data.bankName?.trim()
    ) {
      throw new BadRequestException('All beneficiary details are required.');
    }

    return this.prisma.beneficiary.create({
      data: {
        userId,
        accountName: data.accountName.trim(),
        accountNumber: data.accountNumber.trim(),
        bankCode: data.bankCode.trim(),
        bankName: data.bankName.trim(),
      },
    });
  }

  async findAll(userId: string) {
    return this.prisma.beneficiary.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }
}