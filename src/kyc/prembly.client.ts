import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DojahLivenessResult, DojahSelfieResult } from './dojah.client';

/**
 * Prembly (IdentityPass) — Nigerian identity verification (https://docs.prembly.com).
 *  1. Liveness: is this selfie a real, live person?
 *  2. Face match: does the selfie match the photo on the NIN / BVN record?
 * Auth: `x-api-key` (secret key) + `app-id` headers. Sandbox and live use the
 * SAME base URL; only the keys differ (pick sandbox keys in the dashboard).
 *
 * It returns the same shapes as DojahClient, so KycService can use either.
 */
const PATHS = {
  liveness: '/identitypass/verification/biometrics/face/liveliness_check',
  NIN: '/verification/nin_w_face',
  BVN: '/identitypass/verification/bvn_w_face',
} as const;

interface FaceData {
  status?: boolean;
  message?: string;
  confidence?: number | string;
}

@Injectable()
export class PremblyClient {
  private readonly baseUrl: string;
  private readonly appId: string;
  private readonly apiKey: string;
  /** Face-match pass mark, 70-100 (Prembly's allowed range). */
  private readonly faceThreshold: number;
  /** Liveness pass mark, 0-100. */
  private readonly livenessThreshold: number;

  constructor(config: ConfigService) {
    this.baseUrl = (config.get<string>('PREMBLY_BASE_URL') ?? 'https://api.prembly.com').replace(/\/+$/, '');
    this.appId = config.get<string>('PREMBLY_APP_ID') ?? '';
    this.apiKey = config.get<string>('PREMBLY_API_KEY') ?? '';
    this.faceThreshold = Number(config.get<string>('PREMBLY_FACE_THRESHOLD') ?? 80);
    this.livenessThreshold = Number(config.get<string>('PREMBLY_LIVENESS_THRESHOLD') ?? 50);
  }

  get configured(): boolean {
    return !!(this.appId && this.apiKey);
  }

  async checkLiveness(imageBase64: string): Promise<DojahLivenessResult> {
    const body = await this.post(PATHS.liveness, { image: imageBase64 });
    const probability = toPercent(body.confidence_in_percentage ?? body.confidence);
    const verified = body.status === true && body.verification?.status !== 'NOT_VERIFIED';
    return { passed: verified && probability >= this.livenessThreshold, probability };
  }

  async verifySelfie(idType: 'BVN' | 'NIN', idNumber: string, selfieBase64: string): Promise<DojahSelfieResult> {
    const body = await this.post(PATHS[idType], {
      number: idNumber,
      image: selfieBase64,
      face_confidence_threshold: this.faceThreshold,
    });
    // IMPORTANT: a top-level `status: true` only means "the ID was found".
    // Whether the FACE matched is in face_data (top level for NIN, under data for BVN).
    const face: FaceData = body.face_data ?? body.data?.face_data ?? {};
    const confidence = toPercent(face.confidence);
    const person = body.nin_data ?? body.data ?? {};
    return {
      match: face.status === true && confidence >= this.faceThreshold,
      confidence,
      firstName: person.firstname ?? person.firstName,
      lastName: person.surname ?? person.lastName,
    };
  }

  private async post(path: string, payload: unknown): Promise<Record<string, any>> {
    if (!this.configured) {
      throw new ServiceUnavailableException('KYC provider is not configured (PREMBLY_APP_ID / PREMBLY_API_KEY).');
    }
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'x-api-key': this.apiKey,
          'app-id': this.appId,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BadGatewayException('Unable to reach the KYC provider. Please try again.');
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;

    if (res.status === 401 || res.status === 403) {
      throw new BadGatewayException(
        'The KYC provider rejected our credentials. Check PREMBLY_APP_ID / PREMBLY_API_KEY.',
      );
    }
    if (res.status >= 500) throw new BadGatewayException('KYC provider error. Please try again later.');
    // A 4xx, or status:false, means "this ID / image cannot be verified" — a user problem.
    if (!res.ok || json.status === false) {
      throw new BadRequestException(
        json.detail ?? json.message ?? 'The identity could not be verified with the details provided.',
      );
    }
    return json;
  }
}

/** Prembly sends confidence either as 0-1 or 0-100 (sometimes as text). Always return 0-100. */
export function toPercent(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n <= 1 ? n * 100 : Math.min(n, 100);
}
