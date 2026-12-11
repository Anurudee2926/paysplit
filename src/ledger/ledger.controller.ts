import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDate, IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { PaginationQueryDto } from '../common/pagination';
import { LedgerTransactionType, TransactionStatus } from '../generated/prisma/client';
import { ReportsService } from './reports.service';

export class TransactionsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(LedgerTransactionType)
  type?: LedgerTransactionType;

  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  /** ISO date/time, inclusive. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  /** ISO date/time, inclusive. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

export class ReceiptQueryDto {
  /** json (default) or html (printable). */
  @IsOptional()
  @IsIn(['json', 'html'])
  format?: 'json' | 'html';
}

export class BalancesQueryDto {
  /** true = also fetch the savings-vault balance from the provider and compare. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  includeProvider?: boolean;
}

export class StatementQueryDto {
  /** "collection" or "wallet:<walletId>". */
  @IsString()
  account: string;

  /** Defaults to 30 days ago. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  /** Defaults to now. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  /** json (default) or csv. */
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

/** Read-only for clients. Money movements are recorded by the engine, never by API callers. */
@ApiTags('History & statements')
@ApiBearerAuth()
@Controller()
export class LedgerController {
  constructor(private readonly reports: ReportsService) {}

  @Get('transactions')
  @ApiOperation({ summary: 'Transaction history (every ledger movement), filterable by type, status and date' })
  transactions(@CurrentUser() user: AuthUser, @Query() q: TransactionsQueryDto) {
    return this.reports.transactions(user.id, q);
  }

  @Get('transactions/:id')
  @ApiOperation({ summary: 'One transaction with its double-entry lines' })
  transaction(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reports.transaction(user.id, id);
  }

  @Get('transactions/:id/receipt')
  @ApiProduces('application/json', 'text/html')
  @ApiOperation({ summary: 'Receipt for a transaction (JSON, or printable HTML with ?format=html)' })
  async receipt(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ReceiptQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const receipt = await this.reports.receipt(user.id, id);
    if (q.format !== 'html') return receipt;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return this.reports.receiptHtml(receipt);
  }

  @Get('balances')
  @ApiOperation({
    summary: 'Collection balance (available / ledger / pending out), every wallet balance, and a reconciliation check',
  })
  balances(@CurrentUser() user: AuthUser, @Query() q: BalancesQueryDto) {
    return this.reports.balances(user.id, q.includeProvider === true);
  }

  @Get('statements')
  @ApiProduces('application/json', 'text/csv')
  @ApiOperation({ summary: 'Account statement with opening/closing balance and running balance (JSON or CSV)' })
  async statement(
    @CurrentUser() user: AuthUser,
    @Query() q: StatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    const statement = await this.reports.statement(user.id, q.account, from, to);
    if (q.format !== 'csv') return statement;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="paysplit-statement-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}.csv"`,
    );
    return this.reports.statementCsv(statement);
  }
}
