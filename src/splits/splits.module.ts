import { Module } from '@nestjs/common';
import { TransfersModule } from '../transfers/transfers.module';
import { InternalCronController } from './internal-cron.controller';
import { SchedulerService } from './scheduler.service';
import { SplitScheduleService } from './split-schedule.service';
import { SplitScheduleController, SplitsController } from './splits.controller';
import { SplitsService } from './splits.service';

@Module({
  imports: [TransfersModule],
  controllers: [SplitsController, SplitScheduleController, InternalCronController],
  providers: [SplitsService, SplitScheduleService, SchedulerService],
  exports: [SplitsService],
})
export class SplitsModule {}
