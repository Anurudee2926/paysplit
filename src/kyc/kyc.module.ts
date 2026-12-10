import { Global, Module } from '@nestjs/common';

import { BytidClient } from './bytid.client';
import {
  KycController,
  KycWebhookController,
} from './kyc.controller';
import { KycService } from './kyc.service';
import { KycVerifiedGuard } from './kyc.verified-kyc.guard';

@Global()
@Module({
  controllers: [
    KycController,
    KycWebhookController,
  ],
  providers: [
    BytidClient,
    KycService,
    KycVerifiedGuard,
  ],
  exports: [
    KycService,
    KycVerifiedGuard,
  ],
})
export class KycModule {}