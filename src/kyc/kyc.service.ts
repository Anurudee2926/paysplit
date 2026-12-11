import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { AuditAction, AuditService } from '../audit/audit.service';
import { hashIdentifier, maskIdentifier, safeEqual } from '../common/pii';
import { IdentityType, KycCheckStatus, KycStatus } from '../generated/prisma/client';
import { NotificationsService, NotificationType } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { BytidClient } from './bytid.client';
import { DojahClient } from './dojah.client';

const MAX_ATTEMPTS_PER_DAY = 5;

export type KycProviderName = 'dojah' | 'bytid';

/**
 * Identity verification (KYC). A user is VERIFIED only when BOTH checks pass:
 *  - identity: the BVN/NIN exists and its photo matches the selfie
 *  - liveness: the selfie is a real, live person (not a photo of a photo)
 * Until then the user is in the unverified tier and cannot disburse money.
 */
@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);
  readonly provider: KycProviderName;
  private readonly piiSecret: string;
  private readonly bytidWebhookSecret: string;
  private readonly redirectUrl: string;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly dojah: DojahClient,
    private readonly bytid: BytidClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {
    this.provider = (config.get<string>('KYC_PROVIDER') as KycProviderName) ?? 'dojah';
    this.piiSecret = config.get<string>('PII_HASH_SECRET') ?? 'dev-only-pii-secret-change-me';
    this.bytidWebhookSecret = config.get<string>('BYTID_WEBHOOK_SECRET') ?? '';
    this.redirectUrl =
      config.get<string>('KYC_REDIRECT_URL') ?? config.get<string>('APP_PUBLIC_URL') ?? 'https://example.com';
  }

  hashIdentity(idNumber: string): string {
    return hashIdentifier(idNumber, this.piiSecret);
  }

  // ---------------------------------------------------------------------------
  // Dojah: synchronous verification (number + selfie in one request)
  // ---------------------------------------------------------------------------
  async verifyWithSelfie(userId: string, idType: IdentityType, idNumber: string, selfieImage: string) {
    if (this.provider !== 'dojah') {
      throw new BadRequestException('This server uses the hosted KYC flow. Call POST /kyc/start instead.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus === KycStatus.VERIFIED) throw new ConflictException('You are already verified.');
    await this.assertAttemptsLeft(userId);

    const identityHash = this.hashIdentity(idNumber);
    const owner = await this.prisma.user.findFirst({
      where: { identityNumberHash: identityHash, id: { not: userId } },
      select: { id: true },
    });
    if (owner) throw new ConflictException('This identity is already linked to another PaySplit account.');

    const attempt = await this.prisma.kycVerification.create({
      data: {
        userId,
        provider: 'dojah',
        identityType: idType,
        identityNumberMasked: maskIdentifier(idNumber),
        status: KycCheckStatus.IN_REVIEW,
        identityStatus: KycCheckStatus.IN_REVIEW,
        livenessStatus: KycCheckStatus.IN_REVIEW,
        providerReference: `ps_kyc_${randomUUID()}`,
      },
    });
    await this.prisma.user.update({ where: { id: userId }, data: { kycStatus: KycStatus.IN_REVIEW } });
    await this.audit.record({
      userId,
      action: AuditAction.KYC_STARTED,
      entityType: 'kyc',
      entityId: attempt.id,
      metadata: { provider: 'dojah', idType },
    });

    let livenessPassed = false;
    try {
      // 1) Liveness first: no point matching a face that is not live.
      const liveness = await this.dojah.checkLiveness(selfieImage);
      livenessPassed = liveness.passed;
      if (!liveness.passed) {
        return await this.finish(attempt.id, userId, {
          verified: false,
          livenessStatus: KycCheckStatus.REJECTED,
          identityStatus: KycCheckStatus.PENDING,
          livenessScore: liveness.probability,
          reason: 'Liveness check failed. Take a clear, well-lit selfie of your face and try again.',
        });
      }
      // 2) Face match against the photo held for the BVN / NIN.
      const match = await this.dojah.verifySelfie(idType, idNumber, selfieImage);
      return await this.finish(attempt.id, userId, {
        verified: match.match,
        livenessStatus: KycCheckStatus.VERIFIED,
        identityStatus: match.match ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
        livenessScore: liveness.probability,
        faceMatchScore: match.confidence,
        reason: match.match ? undefined : 'Your selfie did not match the photo on this identity record.',
        identity: { type: idType, masked: maskIdentifier(idNumber), hash: identityHash },
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        // The provider refused the input: the selfie image (liveness step) or the ID number (match step).
        return this.finish(attempt.id, userId, {
          verified: false,
          livenessStatus: livenessPassed ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
          identityStatus: livenessPassed ? KycCheckStatus.REJECTED : KycCheckStatus.PENDING,
          reason: err.message,
        });
      }
      // Provider outage: mark this attempt FAILED (not REJECTED) and let the user retry.
      await this.prisma.kycVerification.update({
        where: { id: attempt.id },
        data: { status: KycCheckStatus.FAILED, failureReason: 'Provider unavailable', completedAt: new Date() },
      });
      await this.prisma.user.update({ where: { id: userId }, data: { kycStatus: user.kycStatus } });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Bytid: hosted flow (user completes it on the provider's page, we get a webhook)
  // ---------------------------------------------------------------------------
  async startHosted(userId: string, idType: IdentityType) {
    if (this.provider !== 'bytid') {
      throw new BadRequestException('This server verifies directly. Call POST /kyc/verify instead.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus === KycStatus.VERIFIED) throw new ConflictException('You are already verified.');
    await this.assertAttemptsLeft(userId);

    const reference = `ps_kyc_${randomUUID()}`;
    const request = await this.bytid.createKycRequest({
      reference,
      idType: idType === IdentityType.BVN ? 'bvn' : 'nin',
      customerName: `${user.firstName} ${user.lastName}`.trim() || user.email,
      customerEmail: user.email,
      redirectUrl: this.redirectUrl,
    });
    const attempt = await this.prisma.kycVerification.create({
      data: {
        userId,
        provider: 'bytid',
        identityType: idType,
        status: KycCheckStatus.IN_REVIEW,
        identityStatus: KycCheckStatus.IN_REVIEW,
        livenessStatus: KycCheckStatus.IN_REVIEW,
        providerReference: reference,
        providerRequestId: request.id,
        providerUrl: request.url,
      },
    });
    await this.prisma.user.update({ where: { id: userId }, data: { kycStatus: KycStatus.IN_REVIEW } });
    await this.audit.record({
      userId,
      action: AuditAction.KYC_STARTED,
      entityType: 'kyc',
      entityId: attempt.id,
      metadata: { provider: 'bytid', idType },
    });
    return { verificationId: attempt.id, status: attempt.status, url: request.url };
  }

  /** Bytid signs webhooks with HMAC-SHA256 (hex) of the raw body in `bytid-signature`. */
  verifyBytidSignature(rawBody: Buffer | undefined, signature: string | undefined): boolean {
    if (!this.bytidWebhookSecret || !rawBody || !signature) return false;
    const expected = hashIdentifier(rawBody.toString('utf8'), this.bytidWebhookSecret);
    return safeEqual(expected, signature.replace(/^sha256=/, '').toLowerCase());
  }

  /** Fetches the authoritative result from Bytid (never trusts the webhook body alone). */
  async processBytidResult(reference: string) {
    const attempt = await this.prisma.kycVerification.findUnique({ where: { providerReference: reference } });
    if (!attempt || !attempt.providerRequestId) throw new NotFoundException('Unknown KYC reference.');
    if (attempt.status !== KycCheckStatus.IN_REVIEW) return attempt; // already processed (duplicate webhook)

    const result = await this.bytid.getKycRequest(attempt.providerRequestId);
    if (result.status === 'pending') return attempt;

    const livenessRaw = result.liveness?.status ?? result.verification?.face_match?.liveness;
    const livenessOk = livenessRaw ? /pass|verified|success|live/i.test(livenessRaw) : result.outcome === 'verified';
    const verified = result.status === 'completed' && result.outcome === 'verified' && livenessOk;
    const idNumber = result.id_number && /^\d{11}$/.test(result.id_number) ? result.id_number : undefined;

    return this.finish(attempt.id, attempt.userId, {
      verified,
      livenessStatus: livenessOk ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
      identityStatus: result.outcome === 'verified' ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
      livenessScore: result.liveness?.score,
      faceMatchScore: result.verification?.face_match?.score,
      reason: verified
        ? undefined
        : `Verification ${result.status === 'expired' ? 'expired' : (result.outcome ?? 'failed')}`,
      identity: idNumber
        ? { type: attempt.identityType, masked: maskIdentifier(idNumber), hash: this.hashIdentity(idNumber) }
        : { type: attempt.identityType },
    });
  }

  // ---------------------------------------------------------------------------
  async status(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { kycStatus: true, identityType: true, identityNumberMasked: true, kycCompletedAt: true },
    });
    const latest = await this.prisma.kycVerification.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        provider: true,
        identityType: true,
        identityNumberMasked: true,
        status: true,
        identityStatus: true,
        livenessStatus: true,
        livenessScore: true,
        faceMatchScore: true,
        providerUrl: true,
        failureReason: true,
        createdAt: true,
        completedAt: true,
      },
    });
    return { provider: this.provider, ...user, latestAttempt: latest };
  }

  history(userId: string) {
    return this.prisma.kycVerification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      omit: { providerRequestId: true },
    });
  }

  private async assertAttemptsLeft(userId: string) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const count = await this.prisma.kycVerification.count({ where: { userId, createdAt: { gte: since } } });
    if (count >= MAX_ATTEMPTS_PER_DAY) {
      throw new HttpException(
        'Too many verification attempts today. Please try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async finish(
    attemptId: string,
    userId: string,
    r: {
      verified: boolean;
      livenessStatus: KycCheckStatus;
      identityStatus: KycCheckStatus;
      livenessScore?: number;
      faceMatchScore?: number;
      reason?: string;
      identity?: { type: IdentityType; masked?: string; hash?: string };
    },
  ) {
    const now = new Date();
    const finalStatus = r.verified ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED;
    const [attempt] = await this.prisma.$transaction([
      this.prisma.kycVerification.update({
        where: { id: attemptId },
        data: {
          status: finalStatus,
          livenessStatus: r.livenessStatus,
          identityStatus: r.identityStatus,
          livenessScore: r.livenessScore,
          faceMatchScore: r.faceMatchScore,
          failureReason: r.reason ?? null,
          completedAt: now,
        },
        omit: { providerRequestId: true },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: r.verified
          ? {
              kycStatus: KycStatus.VERIFIED,
              kycCompletedAt: now,
              identityType: r.identity?.type,
              identityNumberMasked: r.identity?.masked,
              identityNumberHash: r.identity?.hash,
            }
          : { kycStatus: KycStatus.REJECTED },
      }),
    ]);

    await this.audit.record({
      userId,
      action: AuditAction.KYC_COMPLETED,
      entityType: 'kyc',
      entityId: attemptId,
      metadata: { result: finalStatus, liveness: r.livenessStatus, identity: r.identityStatus },
    });
    await this.notifications.notify(
      r.verified
        ? {
            userId,
            type: NotificationType.KYC_VERIFIED,
            title: 'Identity verified',
            body: 'Your identity has been verified. You can now set up your collection account and start splitting your salary.',
            data: { verificationId: attemptId },
          }
        : {
            userId,
            type: NotificationType.KYC_REJECTED,
            title: 'Identity verification unsuccessful',
            body: `We could not verify your identity. ${r.reason ?? ''} You can try again.`.trim(),
            data: { verificationId: attemptId },
          },
    );
    this.logger.log(`KYC attempt ${attemptId} -> ${finalStatus}`);
    return attempt;
  }
}
