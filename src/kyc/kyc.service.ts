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
import {
  checksFailed,
  checksPassed,
  DIDIT_FINAL_STATUSES,
  DiditClient,
  DiditDecision,
  firstScore,
  findIdentityNumber,
} from './didit.client';
import { DojahClient } from './dojah.client';
import { PremblyClient } from './prembly.client';

const MAX_ATTEMPTS_PER_DAY = 5;

export type KycProviderName = 'dojah' | 'prembly' | 'bytid' | 'didit';

/** Fields of a Didit webhook we use. Everything else in the body is ignored. */
export interface DiditWebhookBody {
  webhook_type?: string;
  session_id?: string;
  status?: string;
  vendor_data?: string;
}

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
    private readonly prembly: PremblyClient,
    private readonly bytid: BytidClient,
    private readonly didit: DiditClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {
    this.provider = (config.get<string>('KYC_PROVIDER') as KycProviderName) ?? 'dojah';
    this.piiSecret = config.get<string>('PII_HASH_SECRET') ?? 'dev-only-pii-secret-change-me';
    this.bytidWebhookSecret = config.get<string>('BYTID_WEBHOOK_SECRET') ?? '';
    this.redirectUrl =
      config.get<string>('KYC_REDIRECT_URL') ?? config.get<string>('APP_PUBLIC_URL') ?? 'https://example.com';
  }

  /** Bytid and Didit are "hosted": the user completes the checks on the provider's own page. */
  get isHosted(): boolean {
    return this.provider === 'bytid' || this.provider === 'didit';
  }

  /** The provider that checks "number + selfie" directly (Dojah or Prembly). */
  private get selfieProvider(): DojahClient | PremblyClient {
    return this.provider === 'prembly' ? this.prembly : this.dojah;
  }

  hashIdentity(idNumber: string): string {
    return hashIdentifier(idNumber, this.piiSecret);
  }

  // ---------------------------------------------------------------------------
  // Dojah or Prembly: synchronous verification (number + selfie in one request)
  // ---------------------------------------------------------------------------
  async verifyWithSelfie(userId: string, idType: IdentityType, idNumber: string, selfieImage: string) {
    if (this.isHosted) {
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
        provider: this.provider,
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
      metadata: { provider: this.provider, idType },
    });

    let livenessPassed = false;
    try {
      // 1) Liveness first: no point matching a face that is not live.
      const liveness = await this.selfieProvider.checkLiveness(selfieImage);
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
      const match = await this.selfieProvider.verifySelfie(idType, idNumber, selfieImage);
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
  // Hosted flow (Didit or Bytid): the user completes it on the provider's page,
  // then the provider sends us a signed webhook.
  // ---------------------------------------------------------------------------
  async startHosted(userId: string, idType: IdentityType) {
    if (!this.isHosted) {
      throw new BadRequestException('This server verifies directly. Call POST /kyc/verify instead.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus === KycStatus.VERIFIED) throw new ConflictException('You are already verified.');
    await this.assertAttemptsLeft(userId);

    const reference = `ps_kyc_${randomUUID()}`;
    const hosted =
      this.provider === 'didit'
        ? await this.createDiditSession(user, reference)
        : await this.createBytidRequest(user, idType, reference);

    const attempt = await this.prisma.kycVerification.create({
      data: {
        userId,
        provider: this.provider,
        identityType: idType,
        status: KycCheckStatus.IN_REVIEW,
        identityStatus: KycCheckStatus.IN_REVIEW,
        livenessStatus: KycCheckStatus.IN_REVIEW,
        providerReference: reference,
        providerRequestId: hosted.id,
        providerUrl: hosted.url,
      },
    });
    await this.prisma.user.update({ where: { id: userId }, data: { kycStatus: KycStatus.IN_REVIEW } });
    await this.audit.record({
      userId,
      action: AuditAction.KYC_STARTED,
      entityType: 'kyc',
      entityId: attempt.id,
      metadata: { provider: this.provider, idType },
    });
    return { verificationId: attempt.id, status: attempt.status, url: hosted.url };
  }

  private async createDiditSession(user: { id: string; email: string }, reference: string) {
    // vendor_data = our user id: Didit sends it back in every webhook, so we can double-check the owner.
    const session = await this.didit.createSession({
      vendorData: user.id,
      callback: this.redirectUrl,
      email: user.email,
      metadata: { reference },
    });
    return { id: session.session_id, url: session.url };
  }

  private async createBytidRequest(
    user: { email: string; firstName: string | null; lastName: string | null },
    idType: IdentityType,
    reference: string,
  ) {
    const request = await this.bytid.createKycRequest({
      reference,
      idType: idType === IdentityType.BVN ? 'bvn' : 'nin',
      customerName: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email,
      customerEmail: user.email,
      redirectUrl: this.redirectUrl,
    });
    return { id: request.id, url: request.url };
  }

  // ---------------------------------------------------------------------------
  // Didit results
  // ---------------------------------------------------------------------------
  verifyDiditWebhook(rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>) {
    return this.didit.verifyWebhook(rawBody, headers);
  }

  /**
   * Called for every signed Didit webhook. Only a FINAL status (Approved,
   * Declined, Abandoned, Expired…) changes anything, and even then we fetch the
   * decision from Didit ourselves instead of trusting the webhook body.
   * Safe to receive twice: a finished attempt is never processed again.
   */
  async handleDiditWebhook(body: DiditWebhookBody) {
    if (!body.session_id || !body.status || !DIDIT_FINAL_STATUSES.includes(body.status)) return null;
    const attempt = await this.prisma.kycVerification.findUnique({ where: { providerRequestId: body.session_id } });
    if (!attempt || attempt.provider !== 'didit') {
      this.logger.warn(`Didit webhook for an unknown session ${body.session_id} — ignored`);
      return null;
    }
    if (body.vendor_data && body.vendor_data !== attempt.userId) {
      this.logger.warn(`Didit webhook vendor_data does not match the owner of session ${body.session_id} — ignored`);
      return null;
    }
    return this.syncDiditAttempt(attempt);
  }

  /** Backup for a missed webhook: GET /kyc/status asks Didit about an unfinished attempt. */
  private async refreshPendingDidit(userId: string) {
    const attempt = await this.prisma.kycVerification.findFirst({
      where: { userId, provider: 'didit', status: KycCheckStatus.IN_REVIEW, providerRequestId: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
    if (!attempt) return;
    try {
      await this.syncDiditAttempt(attempt);
    } catch (error) {
      // Not fatal: the webhook will still arrive, and the user can check again.
      this.logger.warn(`Could not refresh Didit session for attempt ${attempt.id}: ${String(error)}`);
    }
  }

  private async syncDiditAttempt(attempt: {
    id: string;
    userId: string;
    status: KycCheckStatus;
    identityType: IdentityType;
    providerRequestId: string | null;
  }) {
    if (attempt.status !== KycCheckStatus.IN_REVIEW || !attempt.providerRequestId) return null;
    const decision = await this.didit.getDecision(attempt.providerRequestId);
    switch (decision.status) {
      case 'Approved':
      case 'Declined':
        return this.applyDiditDecision(attempt, decision);
      case 'Abandoned':
      case 'Expired':
      case 'Kyc Expired':
        return this.closeUnfinished(
          attempt,
          `Verification ${decision.status.toLowerCase()} before it was completed. Please start again.`,
        );
      default:
        return null; // Not Started, In Progress, In Review (manual check by Didit)… wait for the next webhook.
    }
  }

  private async applyDiditDecision(
    attempt: { id: string; userId: string; identityType: IdentityType },
    decision: DiditDecision,
  ) {
    const approved = decision.status === 'Approved';
    // Each list must be fully approved. A list the workflow does not produce falls back to the overall result.
    const livenessOk = checksPassed(decision.liveness_checks, approved);
    const faceOk = checksPassed(decision.face_matches, approved);
    const identityChecks = [...(decision.id_verifications ?? []), ...(decision.database_validations ?? [])];
    const identityOk = checksPassed(identityChecks, approved);

    // One identity = one PaySplit account (same rule as the direct flow).
    const idNumber = findIdentityNumber(decision);
    const hash = idNumber ? this.hashIdentity(idNumber) : undefined;
    const duplicate =
      !!hash &&
      !!(await this.prisma.user.findFirst({
        where: { identityNumberHash: hash, id: { not: attempt.userId } },
        select: { id: true },
      }));

    const identityPassed = identityOk && faceOk && !duplicate;
    const verified = approved && livenessOk && identityPassed;
    let reason: string | undefined;
    if (!verified) {
      if (duplicate) reason = 'This identity is already linked to another PaySplit account.';
      else if (checksFailed(decision.liveness_checks))
        reason = 'Liveness check failed. Use good light and make sure only your face is in the camera.';
      else if (checksFailed(decision.face_matches)) reason = 'Your selfie did not match the photo on your ID.';
      else if (checksFailed(identityChecks)) reason = 'We could not verify your identity document.';
      else reason = 'The identity provider could not verify you.';
    }

    return this.finish(attempt.id, attempt.userId, {
      verified,
      livenessStatus: livenessOk ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
      identityStatus: identityPassed ? KycCheckStatus.VERIFIED : KycCheckStatus.REJECTED,
      livenessScore: firstScore(decision.liveness_checks),
      faceMatchScore: firstScore(decision.face_matches),
      reason,
      identity: hash
        ? { type: attempt.identityType, masked: maskIdentifier(idNumber!), hash }
        : { type: attempt.identityType },
    });
  }

  /** The user left, or the session timed out: not a rejection, they can simply start again. */
  private async closeUnfinished(attempt: { id: string; userId: string }, reason: string) {
    const claimed = await this.prisma.kycVerification.updateMany({
      where: { id: attempt.id, status: KycCheckStatus.IN_REVIEW },
      data: { status: KycCheckStatus.FAILED, failureReason: reason, completedAt: new Date() },
    });
    if (claimed.count === 0) return null;
    await this.prisma.user.updateMany({
      where: { id: attempt.userId, kycStatus: KycStatus.IN_REVIEW },
      data: { kycStatus: KycStatus.PENDING },
    });
    await this.audit.record({
      userId: attempt.userId,
      action: AuditAction.KYC_COMPLETED,
      entityType: 'kyc',
      entityId: attempt.id,
      metadata: { result: KycCheckStatus.FAILED, reason },
    });
    return null;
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
    if (this.provider === 'didit') await this.refreshPendingDidit(userId);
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
    // "Claim" the attempt: only an IN_REVIEW attempt can be finished, so two
    // webhooks arriving together can never verify (or notify) twice.
    const attempt = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.kycVerification.updateMany({
        where: { id: attemptId, status: KycCheckStatus.IN_REVIEW },
        data: {
          status: finalStatus,
          livenessStatus: r.livenessStatus,
          identityStatus: r.identityStatus,
          livenessScore: r.livenessScore,
          faceMatchScore: r.faceMatchScore,
          failureReason: r.reason ?? null,
          completedAt: now,
        },
      });
      if (claimed.count === 0) return null;
      await tx.user.update({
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
      });
      return tx.kycVerification.findUniqueOrThrow({ where: { id: attemptId }, omit: { providerRequestId: true } });
    });
    if (!attempt) {
      // Already finished by an earlier call: return it unchanged, no second notification.
      return this.prisma.kycVerification.findUniqueOrThrow({
        where: { id: attemptId },
        omit: { providerRequestId: true },
      });
    }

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
