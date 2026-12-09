import { Module } from '@nestjs/common';
import { WalletsController } from './wallets.controller';
import { WalletsService } from './wallets.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [WalletsController],
  providers: [WalletsService],
})
export class WalletsModule {}