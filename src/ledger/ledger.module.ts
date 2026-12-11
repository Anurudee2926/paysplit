import { Global, Module } from '@nestjs/common';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';
import { ReportsService } from './reports.service';

/** Global: the ledger is used by splits, transfers, pay-ins and wallets. */
@Global()
@Module({
  controllers: [LedgerController],
  providers: [LedgerService, ReportsService],
  exports: [LedgerService],
})
export class LedgerModule {}
