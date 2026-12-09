import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class WalletsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    userId: string,
    data: { name: string },
  ) {
    if (!data.name?.trim()) {
      throw new BadRequestException('Wallet name is required.');
    }

    return this.prisma.wallet.create({
      data: {
        userId,
        name: data.name.trim(),
      },
    });
  }

  async findAll(userId: string) {
    return this.prisma.wallet.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }
}