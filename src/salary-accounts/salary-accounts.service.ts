
import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class SalaryAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    userId: string,
    data: {
      virtualAccountNumber: string;
      bankName: string;
      providerAccountId: string;
    },
  ) {
    if (
      !data.virtualAccountNumber?.trim() ||
      !data.bankName?.trim() ||
      !data.providerAccountId?.trim()
    ) {
      throw new BadRequestException('All salary account details are required.');
    }

    const existing = await this.prisma.salaryAccount.findUnique({
      where: { userId },
    });

    if (existing) {
      throw new BadRequestException('User already has a salary account.');
    }

    return this.prisma.salaryAccount.create({
      data: {
        userId,
        virtualAccountNumber: data.virtualAccountNumber.trim(),
        bankName: data.bankName.trim(),
        providerAccountId: data.providerAccountId.trim(),
      },
    });
  }

  async findOne(userId: string) {
    return this.prisma.salaryAccount.findUnique({
      where: { userId },
    });
  }
}
