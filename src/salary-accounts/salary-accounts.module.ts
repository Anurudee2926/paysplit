import { Module } from '@nestjs/common';
import { SalaryAccountsController } from './salary-accounts.controller';
import { SalaryAccountsService } from './salary-accounts.service';

@Module({
  controllers: [SalaryAccountsController],
  providers: [SalaryAccountsService],
})
export class SalaryAccountsModule {}
