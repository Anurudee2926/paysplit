import { Body, Controller, Get, Headers, HttpCode, Logger, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { Public } from '../auth/public.decorator';
import { StartKycDto, VerifyKycDto } from './dto/start-kyc.dto';
import { KycService } from './kyc.service';
import type { DiditWebhookBody } from './kyc.service';

@ApiTags('KYC')
@ApiBearerAuth()
@Controller('kyc')
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
  @ApiOperation({
    summary: 'Verify identity: BVN or NIN + selfie (liveness and face match) — Dojah or Prembly',
    description:
      'Runs a liveness check on the selfie, then matches it to the photo on the BVN/NIN record. Returns the attempt with status VERIFIED or REJECTED. The raw ID number is never stored.',
  })
  verify(@CurrentUser() user: AuthUser, @Body() dto: VerifyKycDto) {
    return this.kyc.verifyWithSelfie(user.id, dto.idType, dto.idNumber, dto.selfieImage);
  }

  @Post('start')
  @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
  @ApiOperation({
    summary: 'Start the hosted verification flow (KYC_PROVIDER=didit or bytid)',
    description:
      'Returns a URL. Open it: the user scans their ID and takes a liveness selfie on the provider page (Didit). The result arrives by signed webhook; GET /kyc/status also re-checks an unfinished attempt.',
  })
  start(@CurrentUser() user: AuthUser, @Body() dto: StartKycDto) {
    return this.kyc.startHosted(user.id, dto.idType);
  }

  @Get('status')
  @ApiOperation({ summary: 'Current KYC status, which provider is used, and the latest attempt' })
  status(@CurrentUser() user: AuthUser) {
    return this.kyc.status(user.id);
  }

  @Get('verifications')
  @ApiOperation({ summary: 'Recent verification attempts (audit trail)' })
  history(@CurrentUser() user: AuthUser) {
    return this.kyc.history(user.id);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks')
export class KycWebhookController {
  private readonly logger = new Logger(KycWebhookController.name);

  constructor(private readonly kyc: KycService) {}

  @Public()
  @SkipThrottle()
  @Post('bytid')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  webhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('bytid-signature') signature: string | undefined,
    @Body() body: { type?: string; data?: { reference?: string } },
  ) {
    if (!this.kyc.verifyBytidSignature(request.rawBody, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    if (body.type === 'kyc.completed' && typeof body.data?.reference === 'string') {
      // Acknowledge quickly; fetch the authoritative result server-side.
      void this.kyc.processBytidResult(body.data.reference).catch((error: unknown) => {
        this.logger.error('Failed to process Bytid KYC webhook', error instanceof Error ? error.stack : String(error));
      });
    }
    return { received: true };
  }

  /**
   * Didit calls this when a verification changes status. The signature is
   * checked first (401 if wrong). Processing errors return 500 on purpose so
   * Didit retries the delivery.
   */
  @Public()
  @SkipThrottle()
  @Post('didit')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async diditWebhook(@Req() request: RawBodyRequest<Request>, @Body() body: DiditWebhookBody) {
    if (!this.kyc.verifyDiditWebhook(request.rawBody, request.headers)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    await this.kyc.handleDiditWebhook(body);
    return { received: true };
  }
}
