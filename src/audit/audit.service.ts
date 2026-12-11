import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { RequestContext } from '../common/request-context';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.service';

/** Names of the sensitive actions we record. Kept in one place so they stay consistent. */
export const AuditAction = {
  AUTH_SIGNUP: 'auth.signup',
  AUTH_SIGNIN_SUCCEEDED: 'auth.signin.succeeded',
  AUTH_SIGNIN_FAILED: 'auth.signin.failed',
  AUTH_SIGNOUT: 'auth.signout',
  AUTH_PASSWORD_RESET_REQUESTED: 'auth.password_reset.requested',
  AUTH_PASSWORD_RESET_COMPLETED: 'auth.password_reset.completed',
  AUTH_PASSWORD_CHANGED: 'auth.password.changed',
  PROFILE_UPDATED: 'profile.updated',
  KYC_STARTED: 'kyc.started',
  KYC_COMPLETED: 'kyc.completed',
  COLLECTION_ACCOUNT_PROVISIONED: 'collection_account.provisioned',
  WALLET_CREATED: 'wallet.created',
  WALLET_UPDATED: 'wallet.updated',
  WALLET_DELETED: 'wallet.deleted',
  BENEFICIARY_CREATED: 'beneficiary.created',
  BENEFICIARY_UPDATED: 'beneficiary.updated',
  BENEFICIARY_DELETED: 'beneficiary.deleted',
  RULE_CREATED: 'split_rule.created',
  RULE_UPDATED: 'split_rule.updated',
  RULE_DELETED: 'split_rule.deleted',
  SCHEDULE_UPDATED: 'split_schedule.updated',
  SPLIT_RUN_REQUESTED: 'split.run_requested',
  TRANSFER_RETRIED: 'transfer.retried',
  PAYIN_RECEIVED: 'payin.received',
  TEST_PAYIN_CREATED: 'payin.test_checkout_created',
} as const;

export interface AuditInput {
  userId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  /** Never put secrets, passwords or raw ID numbers in here. */
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records an action. Failures are logged, never thrown: a broken audit write
   * must not undo a payment that already happened.
   */
  async record(input: AuditInput): Promise<void> {
    const ctx = RequestContext.get();
    try {
      await this.prisma.auditLog.create({
        data: {
          userId: input.userId ?? null,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
          ip: ctx?.ip,
          userAgent: ctx?.userAgent,
        },
      });
    } catch (err) {
      this.logger.error(`Audit write failed for ${input.action}: ${(err as Error).message}`);
    }
  }

  async list(userId: string, q: PaginationQueryDto) {
    const where = { userId };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.auditLog.count({ where }),
    ]);
    return toPage(items, total, q);
  }
}
