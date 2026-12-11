import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { HePaidClient } from './hepaid.client';
import type { HePaidBank } from './hepaid.types';
import { toHttpError } from './provider-errors';

export class ResolveAccountQueryDto {
  /** Bank code from GET /banks, e.g. "058". */
  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'bankCode must be 3-6 digits.' })
  bankCode: string;

  /** 10-digit NUBAN account number. */
  @IsString()
  @Matches(/^\d{10}$/, { message: 'accountNumber must be exactly 10 digits.' })
  accountNumber: string;
}

const BANKS_CACHE_MS = 6 * 60 * 60 * 1000;

@ApiTags('Banks')
@ApiBearerAuth()
@Controller('banks')
export class BanksController {
  private cache?: { at: number; banks: HePaidBank[] };

  constructor(private readonly hepaid: HePaidClient) {}

  @Get()
  @ApiOperation({ summary: 'List Nigerian banks and the codes to use for beneficiaries (cached)' })
  async list() {
    if (this.cache && Date.now() - this.cache.at < BANKS_CACHE_MS) return this.cache.banks;
    try {
      const banks = await this.hepaid.listBanks('NGN');
      this.cache = { at: Date.now(), banks };
      return banks;
    } catch (err) {
      throw toHttpError(err);
    }
  }

  @Get('resolve')
  @ApiOperation({ summary: 'Look up the account holder name (name enquiry) before saving a beneficiary' })
  async resolve(@Query() q: ResolveAccountQueryDto) {
    try {
      return await this.hepaid.resolveAccount(q.bankCode, q.accountNumber);
    } catch (err) {
      throw toHttpError(err);
    }
  }
}
