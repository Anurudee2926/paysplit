import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import { lagosDateKey } from '../common/lagos-time';
import { SplitFrequency, SplitTrigger } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateScheduleDto } from './dto/splits.dto';
import { computeNextRunAt } from './schedule.util';
import { SplitsService } from './splits.service';

/** Defaults used until the user saves a schedule: monthly on the 25th at 09:00, auto-split on pay-in. */
export const DEFAULT_SCHEDULE = {
  frequency: SplitFrequency.MONTHLY,
  dayOfMonth: 25,
  dayOfWeek: null,
  hour: 9,
  autoSplitOnPayIn: true,
  enabled: false,
} as const;

@Injectable()
export class SplitScheduleService {
  private readonly logger = new Logger(SplitScheduleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly splits: SplitsService,
    private readonly audit: AuditService,
  ) {}

  async get(userId: string) {
    const schedule = await this.prisma.splitSchedule.findUnique({ where: { userId } });
    return schedule ?? { ...DEFAULT_SCHEDULE, userId, nextRunAt: null, lastRunAt: null, isDefault: true };
  }

  async upsert(userId: string, dto: UpdateScheduleDto) {
    const current = await this.get(userId);
    const frequency = dto.frequency ?? current.frequency;
    const merged = {
      frequency,
      dayOfMonth: frequency === SplitFrequency.MONTHLY ? (dto.dayOfMonth ?? current.dayOfMonth ?? 25) : null,
      dayOfWeek: frequency === SplitFrequency.WEEKLY ? (dto.dayOfWeek ?? current.dayOfWeek ?? 5) : null,
      hour: dto.hour ?? current.hour,
      autoSplitOnPayIn: dto.autoSplitOnPayIn ?? current.autoSplitOnPayIn,
      enabled: dto.enabled ?? ('isDefault' in current ? true : current.enabled),
    };
    if (frequency === SplitFrequency.MONTHLY && dto.dayOfWeek !== undefined) {
      throw new BadRequestException('dayOfWeek is only used with WEEKLY schedules.');
    }
    const nextRunAt = merged.enabled ? computeNextRunAt(merged, new Date()) : null;
    const saved = await this.prisma.splitSchedule.upsert({
      where: { userId },
      create: { userId, ...merged, nextRunAt },
      update: { ...merged, nextRunAt },
    });
    await this.audit.record({
      userId,
      action: AuditAction.SCHEDULE_UPDATED,
      entityType: 'split_schedule',
      entityId: saved.id,
      metadata: { ...merged, nextRunAt: nextRunAt?.toISOString() ?? null },
    });
    return saved;
  }

  /**
   * Runs every schedule that is due. Each one is first "claimed" by moving its
   * nextRunAt forward with a compare-and-set, so two servers never both run
   * it; the unique cycleKey on SplitRun is a second safety net.
   */
  async runDue(limit = 50): Promise<number> {
    const now = new Date();
    const due = await this.prisma.splitSchedule.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      orderBy: { nextRunAt: 'asc' },
      take: limit,
    });
    let ran = 0;
    for (const s of due) {
      const dueAt = s.nextRunAt!;
      const claimed = await this.prisma.splitSchedule.updateMany({
        where: { id: s.id, nextRunAt: dueAt },
        data: { nextRunAt: computeNextRunAt(s, now), lastRunAt: now },
      });
      if (claimed.count === 0) continue;
      try {
        await this.splits.run({
          userId: s.userId,
          trigger: SplitTrigger.SCHEDULED,
          cycleKey: `schedule:${lagosDateKey(dueAt)}`,
          dispatch: 'background',
        });
        ran++;
      } catch (err) {
        this.logger.error(`Scheduled split for ${s.userId} failed: ${(err as Error).message}`);
      }
    }
    return ran;
  }
}
