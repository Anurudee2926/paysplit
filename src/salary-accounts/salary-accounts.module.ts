
import { Module } from '@nestjs/common';
import { SalaryAccountsController } from './salary-accounts.controller';
import { SalaryAccountsService } from './salary-accounts.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [SalaryAccountsController],
  providers: [SalaryAccountsService],
})
export class SalaryAccountsModule {}
