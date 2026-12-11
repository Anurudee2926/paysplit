import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface DojahLivenessResult {
  passed: boolean;
  /** 0-100. Dojah treats > 50 as live. */
  probability: number;
}

export interface DojahSelfieResult {
  match: boolean;
  /** 0-100 face-match confidence. */
  confidence: number;
  firstName?: string;
  lastName?: string;
}

/**
 * Dojah (https://docs.dojah.io) — Nigerian identity verification.
 *  1. Liveness: is this selfie a real, live person?   POST /api/v1/ml/liveness
 *  2. Face match against the photo on the BVN / NIN:  POST /api/v1/kyc/{bvn|nin}/verify
 * Auth: `AppId` header + secret key in `Authorization` (no "Bearer" prefix).
 * The sandbox base URL is https://sandbox.dojah.io (set DOJAH_BASE_URL for live).
 */
@Injectable()
export class DojahClient {
  private readonly baseUrl: string;
  private readonly appId: string;
  private readonly secretKey: string;
  private readonly matchThreshold: number;

  constructor(config: ConfigService) {
    this.baseUrl = (config.get<string>('DOJAH_BASE_URL') ?? 'https://sandbox.dojah.io').replace(/\/+$/, '');
    this.appId = config.get<string>('DOJAH_APP_ID') ?? '';
    this.secretKey = config.get<string>('DOJAH_SECRET_KEY') ?? '';
    this.matchThreshold = Number(config.get<string>('DOJAH_MATCH_THRESHOLD') ?? 90);
  }

  get configured(): boolean {
    return !!(this.appId && this.secretKey);
  }

  async checkLiveness(imageBase64: string): Promise<DojahLivenessResult> {
    const body = await this.post<{
      entity?: { liveness?: { liveness_check?: boolean; liveness_probability?: number } };
    }>('/api/v1/ml/liveness', { image: imageBase64 });
    const liveness = body.entity?.liveness;
    let probability = Number(liveness?.liveness_probability ?? 0);
    if (probability <= 1) probability *= 100; // some responses use 0-1, others 0-100
    return { passed: liveness?.liveness_check === true || probability > 50, probability };
  }

  async verifySelfie(idType: 'BVN' | 'NIN', idNumber: string, selfieBase64: string): Promise<DojahSelfieResult> {
    const path = idType === 'BVN' ? '/api/v1/kyc/bvn/verify' : '/api/v1/kyc/nin/verify';
    const field = idType === 'BVN' ? 'bvn' : 'nin';
    const body = await this.post<{ entity?: Record<string, any> }>(path, {
      [field]: idNumber,
      selfie_image: selfieBase64,
      threshold: this.matchThreshold,
    });
    const entity = body.entity ?? {};
    const sv = entity.selfie_verification ?? {};
    return {
      match: sv.match === true,
      confidence: Number(sv.confidence_value ?? 0),
      firstName: entity.first_name ?? entity.firstname,
      lastName: entity.last_name ?? entity.surname,
    };
  }

  private async post<T>(path: string, payload: unknown): Promise<T> {
    if (!this.configured) {
      throw new ServiceUnavailableException('KYC provider is not configured (DOJAH_APP_ID / DOJAH_SECRET_KEY).');
    }
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { AppId: this.appId, Authorization: this.secretKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BadGatewayException('Unable to reach the KYC provider. Please try again.');
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok) return json as T;
    // 400/404 here mean "this ID/selfie cannot be verified" — a user problem, not ours.
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      throw new BadRequestException(json.error ?? 'The identity could not be verified with the details provided.');
    }
    throw new BadGatewayException('KYC provider error. Please try again later.');
  }
}
