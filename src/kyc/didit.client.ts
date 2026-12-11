import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/pii';

/**
 * Didit (https://docs.didit.me) — hosted identity verification.
 *  1. We create a "session" for a user and get back a URL.
 *  2. The user opens it and does NIN/BVN + liveness selfie + face match on Didit's page.
 *  3. Didit sends a signed webhook; we then fetch the decision ourselves.
 * Auth: one `x-api-key` header. Which checks run is set by the workflow (DIDIT_WORKFLOW_ID).
 */
const API = 'https://verification.didit.me/v3';
const WEBHOOK_TOLERANCE_SECONDS = 300;

/** Final session statuses Didit can report. */
export type DiditStatus =
  | 'Not Started'
  | 'In Progress'
  | 'Approved'
  | 'Declined'
  | 'In Review'
  | 'Abandoned'
  | 'Expired'
  | 'Kyc Expired'
  | 'Resubmitted'
  | 'Awaiting User';

/** Statuses after which a session will not change by itself any more. */
export const DIDIT_FINAL_STATUSES: readonly string[] = ['Approved', 'Declined', 'Abandoned', 'Expired', 'Kyc Expired'];

export interface DiditSession {
  session_id: string;
  url: string;
  status: DiditStatus;
}

/** One result inside a decision, e.g. a liveness check or a face match. */
export interface DiditCheck {
  status?: string;
  score?: number;
  [key: string]: unknown;
}

export interface DiditDecision {
  session_id: string;
  status: DiditStatus;
  liveness_checks?: DiditCheck[];
  face_matches?: DiditCheck[];
  database_validations?: DiditCheck[];
  id_verifications?: DiditCheck[];
  [key: string]: unknown;
}

@Injectable()
export class DiditClient {
  private readonly apiKey: string;
  private readonly workflowId: string;
  private readonly webhookSecret: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('DIDIT_API_KEY') ?? '';
    this.workflowId = config.get<string>('DIDIT_WORKFLOW_ID') ?? '';
    this.webhookSecret = config.get<string>('DIDIT_WEBHOOK_SECRET') ?? '';
  }

  get configured(): boolean {
    return !!(this.apiKey && this.workflowId);
  }

  /** Starts a verification for one user. `vendorData` = our user id (Didit echoes it back). */
  createSession(input: { vendorData: string; callback?: string; email?: string; metadata?: Record<string, string> }) {
    return this.request<DiditSession>('POST', '/session/', {
      workflow_id: this.workflowId,
      vendor_data: input.vendorData,
      callback: input.callback,
      metadata: input.metadata,
      contact_details: input.email ? { email: input.email } : undefined,
    });
  }

  getDecision(sessionId: string) {
    return this.request<DiditDecision>('GET', `/session/${encodeURIComponent(sessionId)}/decision/`);
  }

  /**
   * Checks a webhook really came from Didit:
   *  - X-Timestamp must be within 5 minutes (blocks replays of old messages)
   *  - X-Signature-V2 = HMAC-SHA256(canonical JSON of the body), or
   *  - X-Signature    = HMAC-SHA256(exact raw body bytes)
   * (the "-Previous" variants are accepted for 24h after a secret rotation).
   */
  verifyWebhook(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
    nowMs = Date.now(),
  ) {
    if (!this.webhookSecret || !rawBody) return false;
    const header = (name: string) => {
      const v = headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const timestamp = Number(header('x-timestamp'));
    if (!Number.isFinite(timestamp) || Math.abs(nowMs / 1000 - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return false;

    const hmac = (data: string | Buffer) => createHmac('sha256', this.webhookSecret).update(data).digest('hex');
    const matches = (expected: string, ...names: string[]) =>
      names.some((n) => {
        const got = header(n);
        return !!got && safeEqual(expected, got.toLowerCase());
      });

    let canonical: string | undefined;
    try {
      canonical = canonicalJson(JSON.parse(rawBody.toString('utf8')));
    } catch {
      return false;
    }
    return (
      matches(hmac(canonical), 'x-signature-v2', 'x-signature-v2-previous') ||
      matches(hmac(rawBody), 'x-signature', 'x-signature-previous')
    );
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!this.configured) {
      throw new ServiceUnavailableException('KYC provider is not configured (DIDIT_API_KEY / DIDIT_WORKFLOW_ID).');
    }
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: { 'x-api-key': this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BadGatewayException('Unable to reach the KYC provider. Please try again.');
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok) return json as T;
    if (res.status === 401 || res.status === 403) {
      throw new BadGatewayException('The KYC provider rejected our credentials. Check DIDIT_API_KEY.');
    }
    if (res.status === 400) {
      throw new BadRequestException(json.detail ?? 'The KYC provider rejected the request.');
    }
    throw new BadGatewayException('KYC provider error. Please try again later.');
  }
}

/**
 * Didit's canonical JSON for X-Signature-V2: keys sorted recursively, arrays in
 * order, compact (no spaces), Unicode kept as-is. (JSON.parse already turns
 * 100.0 into 100, which is the "whole floats become integers" rule.)
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** "Approved"/"approved"/"APPROVED" -> true. A missing list counts as "not passed". */
export function allApproved(checks: DiditCheck[] | undefined): boolean {
  return !!checks?.length && checks.every((c) => String(c.status ?? '').toLowerCase() === 'approved');
}

/** Uses a check list when the workflow produced one; otherwise falls back to the session's overall result. */
export function checksPassed(checks: DiditCheck[] | undefined, fallback: boolean): boolean {
  return checks?.length ? allApproved(checks) : fallback;
}

/** True only when the list exists and at least one entry in it is not approved. */
export function checksFailed(checks: DiditCheck[] | undefined): boolean {
  return !!checks?.length && !allApproved(checks);
}

/** Didit scores are 0-100; we keep the first one for the audit trail. */
export function firstScore(checks: DiditCheck[] | undefined): number | undefined {
  const score = checks?.find((c) => typeof c.score === 'number')?.score;
  return typeof score === 'number' ? score : undefined;
}

/** Finds an 11-digit NIN/BVN anywhere in the identity results (to hash it; never stored raw). */
export function findIdentityNumber(decision: DiditDecision): string | undefined {
  const sources = [...(decision.database_validations ?? []), ...(decision.id_verifications ?? [])];
  for (const s of sources) {
    for (const key of ['identification_number', 'personal_number', 'document_number', 'nin', 'bvn', 'number']) {
      const v = s[key];
      if (typeof v === 'string' && /^\d{11}$/.test(v)) return v;
    }
  }
  return undefined;
}
