import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service';
import type { TokenClaims } from '../auth/token-verifier.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateProfileDto } from './dto/update-profile.dto';

/** Fields that are safe to send back to the user (no hashes). */
const PROFILE_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  kycStatus: true,
  identityType: true,
  identityNumberMasked: true,
  kycCompletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** First sight of a verified token creates the profile row (id = provider user id). */
  async ensureFromClaims(claims: TokenClaims) {
    const existing = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: { id: true, email: true },
    });
    if (existing) return existing;

    const meta = claims.user_metadata ?? {};
    const [first = '', ...rest] = (meta.full_name ?? '').split(' ');
    return this.prisma.user.upsert({
      where: { id: claims.sub },
      update: {},
      create: {
        id: claims.sub,
        email: (claims.email ?? `${claims.sub}@users.invalid`).toLowerCase(),
        firstName: meta.first_name ?? first,
        lastName: meta.last_name ?? rest.join(' '),
      },
      select: { id: true, email: true },
    });
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: PROFILE_SELECT });
    if (!user) throw new NotFoundException('User not found.');
    return user;
  }

  async update(id: string, dto: UpdateProfileDto) {
    const user = await this.prisma.user.update({
      where: { id },
      data: { firstName: dto.firstName, lastName: dto.lastName, phone: dto.phone },
      select: PROFILE_SELECT,
    });
    await this.audit.record({
      userId: id,
      action: AuditAction.PROFILE_UPDATED,
      entityType: 'user',
      entityId: id,
      metadata: { fields: Object.keys(dto) },
    });
    return user;
  }
}
