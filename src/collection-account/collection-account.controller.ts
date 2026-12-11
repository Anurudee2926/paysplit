import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { PaginationQueryDto } from '../common/pagination';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { KycVerifiedGuard } from '../kyc/kyc.verified-kyc.guard';
import { CollectionAccountService } from './collection-account.service';
import { ProvisionCollectionAccountDto, TestPayInDto } from './dto/collection-account.dto';
import { PayInsService } from './payins.service';

@ApiTags('Collection account')
@ApiBearerAuth()
@Controller('collection-account')
export class CollectionAccountController {
  constructor(
    private readonly accounts: CollectionAccountService,
    private readonly payIns: PayInsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The dedicated account number that receives salary, its status and balance' })
  get(@CurrentUser() user: AuthUser) {
    return this.accounts.get(user.id);
  }

  @Post()
  @HttpCode(200)
  @Idempotent()
  @UseGuards(KycVerifiedGuard)
  @ApiOperation({
    summary: 'Open the collection account (virtual account + savings vault) — requires KYC',
    description: 'Safe to call again: it only finishes the parts that are not active yet.',
  })
  provision(@CurrentUser() user: AuthUser, @Body() dto: ProvisionCollectionAccountDto) {
    return this.accounts.provision(user.id, dto.idType, dto.idNumber);
  }

  @Get('pay-ins')
  @ApiOperation({ summary: 'Money received into the collection account (newest first)' })
  listPayIns(@CurrentUser() user: AuthUser, @Query() q: PaginationQueryDto) {
    return this.payIns.list(user.id, q);
  }

  @Post('test-pay-ins')
  @Idempotent()
  @ApiOperation({
    summary: 'SANDBOX: create a test salary pay-in (hosted checkout)',
    description:
      'Returns a `checkoutUrl`. Pay it with the gateway test card; the signed webhook then credits the collection account and the split runs automatically. Only works with a hp_test_ key.',
  })
  createTestPayIn(@CurrentUser() user: AuthUser, @Body() dto: TestPayInDto) {
    return this.accounts.createTestPayIn(user.id, BigInt(dto.amount), dto.callbackUrl);
  }

  @Post('test-pay-ins/:reference/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'SANDBOX: confirm a test pay-in with the provider (if the webhook has not arrived)' })
  verifyTestPayIn(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.accounts.verifyTestPayIn(user.id, reference);
  }

  @Post('simulate-pay-in')
  @Idempotent()
  @ApiOperation({
    summary: 'DEV ONLY: credit the collection account without the provider',
    description: 'Disabled unless ENABLE_PAYIN_SIMULATION=true. Provider transfers will need real sandbox balance.',
  })
  simulate(@CurrentUser() user: AuthUser, @Body() dto: TestPayInDto) {
    return this.accounts.simulatePayIn(user.id, BigInt(dto.amount));
  }
}
