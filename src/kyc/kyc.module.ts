import { Global, Module } from '@nestjs/common';
import { BytidClient } from './bytid.client';
import { DiditClient } from './didit.client';
import { DojahClient } from './dojah.client';
import { PremblyClient } from './prembly.client';
import { KycController, KycWebhookController } from './kyc.controller';
import { KycService } from './kyc.service';
import { KycVerifiedGuard } from './kyc.verified-kyc.guard';

@Global()
@Module({
  controllers: [KycController, KycWebhookController],
  providers: [BytidClient, DiditClient, DojahClient, PremblyClient, KycService, KycVerifiedGuard],
  exports: [KycService, KycVerifiedGuard],
})
export class KycModule {}
