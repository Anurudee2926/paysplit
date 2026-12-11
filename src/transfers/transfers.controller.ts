import { Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { PaginationQueryDto } from '../common/pagination';
import { TransferKind, TransferStatus } from '../generated/prisma/client';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { KycVerifiedGuard } from '../kyc/kyc.verified-kyc.guard';
import { TransfersService } from './transfers.service';

export class ListTransfersQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(TransferStatus)
  status?: TransferStatus;

  /** BANK_TRANSFER (to a beneficiary) or SAVINGS_CREDIT (into a wallet). */
  @IsOptional()
  @IsEnum(TransferKind)
  kind?: TransferKind;
}

@ApiTags('Transfers')
@ApiBearerAuth()
@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Get()
  @ApiOperation({ summary: 'List money movements made by splits (bank transfers and savings moves)' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListTransfersQueryDto) {
    return this.transfers.list(user.id, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One transfer with its provider status' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.findOne(user.id, id);
  }

  @Post(':id/retry')
  @Idempotent()
  @UseGuards(KycVerifiedGuard)
  @ApiOperation({
    summary: 'Retry a FAILED or REVERSED transfer as a new attempt',
    description:
      'Creates attempt n+1 with a new provider reference, funded from the collection account. Refused if a live attempt already exists, so a beneficiary is never paid twice.',
  })
  retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.retry(user.id, id);
  }
}
