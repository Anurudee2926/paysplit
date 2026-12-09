import { Module } from '@nestjs/common';
import { AllocationsController } from './allocations.controller';
import { AllocationsService } from './allocations.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [AllocationsController],
  providers: [AllocationsService],
})
export class AllocationsModule {}