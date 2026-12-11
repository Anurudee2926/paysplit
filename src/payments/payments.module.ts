import { Global, Module } from '@nestjs/common';
import { BanksController } from './banks.controller';
import { HePaidClient } from './hepaid.client';

/** The payment-provider client, shared app-wide. */
@Global()
@Module({
  controllers: [BanksController],
  providers: [HePaidClient],
  exports: [HePaidClient],
})
export class PaymentsModule {}
