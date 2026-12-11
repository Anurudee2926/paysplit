import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditAction, AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { SplitTrigger } from '../generated/prisma/client';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { KycVerifiedGuard } from '../kyc/kyc.verified-kyc.guard';
import { ListSplitRunsQueryDto, RunSplitDto, UpdateScheduleDto } from './dto/splits.dto';
import { SplitScheduleService } from './split-schedule.service';
import { SplitsService } from './splits.service';

@ApiTags('Splits')
@ApiBearerAuth()
@Controller('splits')
export class SplitsController {
  constructor(
    private readonly splits: SplitsService,
    private readonly audit: AuditService,
  ) {}

  @Post('run')
  @Idempotent()
  @UseGuards(KycVerifiedGuard)
  @ApiOperation({
    summary: 'Run the split now (manual trigger)',
    description:
      'Splits the available collection balance (or `amount`) by your active rules. The Idempotency-Key makes this run happen at most once. Savings moves settle immediately; bank transfers finish when the bank confirms (see GET /splits/{id}).',
  })
  async run(
    @CurrentUser() user: AuthUser,
    @Body() dto: RunSplitDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ) {
    const result = await this.splits.run({
      userId: user.id,
      trigger: SplitTrigger.MANUAL,
      cycleKey: `manual:${idempotencyKey}`,
      amount: dto.amount ? BigInt(dto.amount) : undefined,
      dispatch: 'await',
    });
    await this.audit.record({
      userId: user.id,
      action: AuditAction.SPLIT_RUN_REQUESTED,
      entityType: 'split_run',
      entityId: result.run.id,
      metadata: { amount: dto.amount ?? 'all-available', status: result.run.status },
    });
    return result.run;
  }

  @Get()
  @ApiOperation({ summary: 'Split history (newest first)' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListSplitRunsQueryDto) {
    return this.splits.list(user.id, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One split run with every item and its transfer attempts' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.splits.findOne(user.id, id);
  }
}

@ApiTags('Splits')
@ApiBearerAuth()
@Controller('split-schedule')
export class SplitScheduleController {
  constructor(private readonly schedule: SplitScheduleService) {}

  @Get()
  @ApiOperation({ summary: 'The pay-cycle schedule (defaults shown if never saved)' })
  get(@CurrentUser() user: AuthUser) {
    return this.schedule.get(user.id);
  }

  @Put()
  @ApiOperation({
    summary: 'Set when the automatic split runs',
    description:
      'MONTHLY on dayOfMonth or WEEKLY on dayOfWeek, at `hour` (Lagos time). `autoSplitOnPayIn` also splits each pay-in immediately.',
  })
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateScheduleDto) {
    return this.schedule.upsert(user.id, dto);
  }
}
