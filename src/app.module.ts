import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BeneficiariesModule } from './beneficiaries/beneficiaries.module';
import { CollectionAccountModule } from './collection-account/collection-account.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { BigIntSerializerInterceptor } from './common/bigint.interceptor';
import { requestContextMiddleware } from './common/request-context';
import { validateEnv } from './config/env';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor';
import { KycModule } from './kyc/kyc.module';
import { LedgerModule } from './ledger/ledger.module';
import { LimitsModule } from './limits/limits.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { SplitRulesModule } from './split-rules/split-rules.module';
import { SplitsModule } from './splits/splits.module';
import { TransfersModule } from './transfers/transfers.module';
import { UsersModule } from './users/users.module';
import { WalletsModule } from './wallets/wallets.module';
import { WebhooksModule } from './webhooks/webhooks.module';

/**
 * Root module: wires every feature module together.
 * Global guards run on every request in this order:
 *   1. ThrottlerGuard  – rate limiting (120 requests/minute per IP by default)
 *   2. JwtAuthGuard    – (registered in AuthModule) requires a valid token unless @Public()
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    ScheduleModule.forRoot(),
    // shared infrastructure (global)
    PrismaModule,
    AuditModule,
    NotificationsModule,
    PaymentsModule,
    LedgerModule,
    LimitsModule,
    KycModule,
    // features
    AuthModule,
    UsersModule,
    WalletsModule,
    BeneficiariesModule,
    SplitRulesModule,
    TransfersModule,
    SplitsModule,
    CollectionAccountModule,
    WebhooksModule,
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: BigIntSerializerInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(requestContextMiddleware).forRoutes('*path');
  }
}
