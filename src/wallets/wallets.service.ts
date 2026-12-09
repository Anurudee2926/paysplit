import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWalletDto } from './dto/create-wallet.dto/create-wallet.dto';

@Injectable()
export class WalletsService {
  constructor(private readonly prisma: PrismaService) {}

  create(userId: string, dto: CreateWalletDto) {
    return this.prisma.wallet.create({
      data: { userId, name: dto.name.trim(), currency: dto.currency ?? 'NGN' },
    });
  }

  findAll(userId: string) {
    return this.prisma.wallet.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }
}
