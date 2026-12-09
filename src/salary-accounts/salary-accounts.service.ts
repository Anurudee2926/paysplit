import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSalaryAccountDto } from './dto/create-salary-account.dto/create-salary-account.dto';

@Injectable()
export class SalaryAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * TEMPORARY: details are supplied by the client until Paystack dedicated-account
   * provisioning is wired in. Replace with a server-side provider call.
   */
  async create(userId: string, dto: CreateSalaryAccountDto) {
    const existing = await this.prisma.salaryAccount.findUnique({ where: { userId } });
    if (existing) throw new ConflictException('User already has a salary account.');

    return this.prisma.salaryAccount.create({
      data: {
        userId,
        virtualAccountNumber: dto.virtualAccountNumber,
        bankName: dto.bankName.trim(),
        providerAccountId: dto.providerAccountId.trim(),
      },
    });
  }

  findOne(userId: string) {
    return this.prisma.salaryAccount.findUnique({ where: { userId } });
  }
}
