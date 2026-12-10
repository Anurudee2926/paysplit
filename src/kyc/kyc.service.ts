import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { Public } from '../auth/public.decorator';

import { KycService } from './kyc.service';
import { StartKycDto } from './dto/start-kyc.dto';

@ApiTags('KYC')
@ApiBearerAuth()
@Controller('kyc')
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Post('start')
  @ApiOperation({
    summary: 'Start BVN or NIN identity verification',
  })
  start(
    @CurrentUser() user: AuthUser,
    @Body() dto: StartKycDto,
  ) {
    return this.kyc.start(user.id, dto.idType);
  }

  @Get('status')
  @ApiOperation({
    summary: 'Get current KYC and liveness status',
  })
  status(@CurrentUser() user: AuthUser) {
    return this.kyc.status(user.id);
  }
}

@ApiTags('KYC Webhooks')
@Controller('webhooks')
export class KycWebhookController {
  private readonly logger = new Logger(KycWebhookController.name);

  constructor(private readonly kyc: KycService) {}

  @Public()
  @Post('bytid')
  webhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('bytid-signature') signature: string | undefined,
    @Body() body: {
      type?: string;
      data?: {
        reference?: string;
      };
    },
  ) {
    const valid = this.kyc.verifyWebhookSignature(
      request.rawBody,
      signature,
    );

    if (!valid) {
      throw new BadRequestException(
        'Invalid webhook signature',
      );
    }

    if (
      body.type === 'kyc.completed' &&
      typeof body.data?.reference === 'string'
    ) {
      // Acknowledge quickly. Fetch the authoritative result server-side.
      void this.kyc
        .processWebhook(body.data.reference)
        .catch((error: unknown) => {
          this.logger.error(
            'Failed to process Bytid KYC webhook',
            error instanceof Error ? error.stack : String(error),
          );
        });
    }

    return { received: true };
  }
}
