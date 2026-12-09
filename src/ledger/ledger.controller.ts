

import {
  Controller,
  Get,
  Post,
  Query,
  Body,
} from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { CreateLedgerTransactionDto } from './dto/create-ledger-transaction.dto';

@Controller('ledger')
export class LedgerController {
  constructor(private readonly ledgerService: LedgerService) {}

  @Post()
  create(
    @Query('userId') userId: string,
    @Body() dto: CreateLedgerTransactionDto,
  ) {
    return this.ledgerService.recordTransaction(
      userId,
      dto.reference,
      dto.entries.map((entry) => ({
        ...entry,
        amount: BigInt(entry.amount),
      })),
    );
  }

  @Get()
  findAll(@Query('userId') userId: string) {
    return this.ledgerService.findAll(userId);
  }
}

