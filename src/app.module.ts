
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { UsersModule } from './users/users.module';
import { AllocationsModule } from './allocations/allocations.module';
import { WalletsModule } from './wallets/wallets.module';
import { BeneficiariesModule } from './beneficiaries/beneficiaries.module';
import { LedgerModule } from './ledger/ledger.module';
import { SalaryAccountsModule } from './salary-accounts/salary-accounts.module';
import { PrismaModule } from './prisma/prisma.module';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'paysplit-api',
    }),
    UsersModule,
    AllocationsModule,
    WalletsModule,
    BeneficiariesModule,
    LedgerModule,
    SalaryAccountsModule,
    PrismaModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
