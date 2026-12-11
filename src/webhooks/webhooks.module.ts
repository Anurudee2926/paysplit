import { Module } from '@nestjs/common';
import { CollectionAccountModule } from '../collection-account/collection-account.module';
import { TransfersModule } from '../transfers/transfers.module';
import { HePaidWebhookController } from './hepaid-webhook.controller';
import { HePaidWebhookService } from './hepaid-webhook.service';

@Module({
  imports: [CollectionAccountModule, TransfersModule],
  controllers: [HePaidWebhookController],
  providers: [HePaidWebhookService],
})
export class WebhooksModule {}
