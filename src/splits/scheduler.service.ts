import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { TransfersService } from '../transfers/transfers.service';
import { SplitScheduleService } from './split-schedule.service';

/**
 * Background heartbeat (every minute):
 *  1. run pay-cycle splits that are due
 *  2. reconcile transfers whose outcome we have not heard yet
 *
 * Free hosts may sleep when idle, so the same work can also be triggered from
 * outside with POST /internal/cron/tick (see README: "Keeping the scheduler awake").
 */
@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  private running = false;
  private readonly enabled: boolean;

  constructor(
    config: ConfigService,
    private readonly schedules: SplitScheduleService,
    private readonly transfers: TransfersService,
  ) {
    this.enabled = config.get<string>('SCHEDULER_ENABLED') !== 'false';
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'paysplit-tick' })
  async onCron() {
    if (this.enabled) await this.tick();
  }

  /** One pass. Re-entrant calls are skipped instead of piling up. */
  async tick() {
    if (this.running) return { skipped: true };
    this.running = true;
    try {
      const splitsRun = await this.schedules.runDue();
      const reconciled = await this.transfers.reconcile();
      if (splitsRun || reconciled.checked || reconciled.dispatched) {
        this.logger.log(
          `tick: ${splitsRun} scheduled split(s), ${reconciled.checked} checked, ${reconciled.dispatched} dispatched`,
        );
      }
      return { skipped: false, splitsRun, ...reconciled };
    } catch (err) {
      this.logger.error(`tick failed: ${(err as Error).message}`);
      return { skipped: false, error: 'tick failed' };
    } finally {
      this.running = false;
    }
  }
}
