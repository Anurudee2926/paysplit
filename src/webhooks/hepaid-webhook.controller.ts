import { Body, Controller, Headers, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { HePaidClient } from '../payments/hepaid.client';
import type { HePaidWebhookEvent } from '../payments/hepaid.types';
import { HePaidWebhookService } from './hepaid-webhook.service';

@ApiTags('Webhooks')
@Controller('webhooks')
export class HePaidWebhookController {
  constructor(
    private readonly hepaid: HePaidClient,
    private readonly service: HePaidWebhookService,
  ) {}

  /** Register this URL in the HePaid console: Products → Webhooks → Add endpoint. */
  @Public()
  @SkipThrottle()
  @Post('hepaid')
  @HttpCode(200)
  @ApiHeader({ name: 'HePaid-Signature', required: true, description: 't=<unix>,v1=<hex HMAC-SHA256>' })
  @ApiOperation({
    summary: 'HePaid webhook receiver (called by HePaid, not by apps)',
    description:
      'Verifies the signature over the raw body, de-duplicates by event id, then handles pay-ins and transfer outcomes.',
  })
  receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('hepaid-signature') signature: string | undefined,
    @Body() event: HePaidWebhookEvent,
  ) {
    if (!this.hepaid.verifyWebhookSignature(req.rawBody, signature)) {
      throw new UnauthorizedException('Invalid webhook signature.');
    }
    return this.service.handle(event);
  }
}
