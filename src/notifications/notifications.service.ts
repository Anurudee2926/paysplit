import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from './mail.service';

export const NotificationType = {
  PAYIN_RECEIVED: 'PAYIN_RECEIVED',
  SPLIT_COMPLETED: 'SPLIT_COMPLETED',
  SPLIT_BLOCKED: 'SPLIT_BLOCKED',
  TRANSFER_FAILED: 'TRANSFER_FAILED',
  TRANSFER_REVERSED: 'TRANSFER_REVERSED',
  KYC_VERIFIED: 'KYC_VERIFIED',
  KYC_REJECTED: 'KYC_REJECTED',
} as const;
export type NotificationTypeName = (typeof NotificationType)[keyof typeof NotificationType];

export interface NotifyInput {
  userId: string;
  type: NotificationTypeName;
  title: string;
  /** Plain-text message (used in-app and as the email body). */
  body: string;
  data?: Record<string, unknown>;
  /** Send an email as well as the in-app notification (default true). */
  email?: boolean;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * In-app notifications + transactional emails for key events
 * (pay-in received, split completed, transfer failed, KYC result).
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** Never throws: a notification problem must not break a money flow. */
  async notify(input: NotifyInput): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true, firstName: true },
      });
      if (!user) return;

      const wantsEmail = input.email !== false && !user.email.endsWith('.invalid');
      const notification = await this.prisma.notification.create({
        data: {
          userId: input.userId,
          type: input.type,
          title: input.title,
          body: input.body,
          data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
          emailStatus: wantsEmail ? 'PENDING' : 'SKIPPED',
        },
      });
      if (!wantsEmail) return;

      const greeting = user.firstName ? `Hi ${user.firstName},` : 'Hi,';
      const result = await this.mail.send({
        to: user.email,
        subject: `PaySplit: ${input.title}`,
        text: `${greeting}\n\n${input.body}\n\n— PaySplit`,
        html: `<div style="font-family:Arial,sans-serif;max-width:560px">
<p>${escapeHtml(greeting)}</p>
<p>${escapeHtml(input.body).replace(/\n/g, '<br>')}</p>
<p style="color:#667085;font-size:12px">You are receiving this because of activity on your PaySplit account.</p>
</div>`,
      });
      await this.prisma.notification.update({
        where: { id: notification.id },
        data: {
          emailStatus: result.status,
          emailError: result.status === 'FAILED' ? result.error : result.status === 'SKIPPED' ? result.reason : null,
        },
      });
    } catch (err) {
      this.logger.error(`Notification ${input.type} for ${input.userId} failed: ${(err as Error).message}`);
    }
  }

  async list(userId: string, q: PaginationQueryDto & { unreadOnly?: boolean }) {
    const where: Prisma.NotificationWhereInput = { userId, ...(q.unreadOnly ? { readAt: null } : {}) };
    const [items, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return { ...toPage(items, total, q), unread };
  }

  async markRead(userId: string, id: string) {
    const result = await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 0) {
      const exists = await this.prisma.notification.findFirst({ where: { id, userId } });
      if (!exists) throw new NotFoundException('Notification not found.');
    }
    return this.prisma.notification.findFirst({ where: { id, userId } });
  }

  async markAllRead(userId: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: count };
  }
}
