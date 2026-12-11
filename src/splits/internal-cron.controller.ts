import { Controller, Headers, HttpCode, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { safeEqual } from '../common/pii';
import { SchedulerService } from './scheduler.service';

/**
 * Lets an external cron service (e.g. cron-job.org or GitHub Actions) wake a
 * sleeping free-tier server and run the scheduler. Protected by CRON_SECRET.
 */
@ApiExcludeController()
@Controller('internal/cron')
export class InternalCronController {
  private readonly secret?: string;

  constructor(
    config: ConfigService,
    private readonly scheduler: SchedulerService,
  ) {
    this.secret = config.get<string>('CRON_SECRET');
  }

  @Public()
  @SkipThrottle()
  @Post('tick')
  @HttpCode(200)
  tick(@Headers('x-cron-secret') provided?: string) {
    if (!this.secret) throw new NotFoundException();
    if (!provided || !safeEqual(provided, this.secret)) throw new UnauthorizedException();
    return this.scheduler.tick();
  }
}
