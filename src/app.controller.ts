import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from './auth/public.decorator';
import { PrismaService } from './prisma/prisma.service';

@ApiTags('Health')
@SkipThrottle()
@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'API name and where to find the docs' })
  root() {
    return { name: 'PaySplit API', version: '1.0.0', docs: '/docs', openapi: '/openapi.json' };
  }

  /** Liveness probe for the host (does not touch the database). */
  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Liveness: the process is up' })
  health() {
    return { status: 'ok' };
  }

  /** Readiness probe: can we reach the database? */
  @Public()
  @Get('health/ready')
  @ApiOperation({ summary: 'Readiness: the database is reachable' })
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', database: 'up' };
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'down' });
    }
  }
}
