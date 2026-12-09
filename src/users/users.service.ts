import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { TokenClaims } from '../auth/token-verifier.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** First sight of a verified token creates the profile row (id = provider user id). */
  async ensureFromClaims(claims: TokenClaims) {
    const existing = await this.prisma.user.findUnique({ where: { id: claims.sub } });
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
    });
  }

  findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }
}
