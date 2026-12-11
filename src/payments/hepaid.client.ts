import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../common/pii';
import type {
  HePaidBalance,
  HePaidBank,
  HePaidEnvelope,
  HePaidIdentityType,
  HePaidResolvedAccount,
  HePaidTransaction,
  HePaidTransfer,
  HePaidVirtualAccount,
  HePaidWallet,
  HePaidWalletCredit,
} from './hepaid.types';

/**
 * An error from HePaid (or from reaching it).
 *  - `retryable: true`  -> outcome unknown or temporary (network, 5xx, 429, key in progress).
 *                          Retry later with the SAME Idempotency-Key; HePaid will not repeat
 *                          a request it already processed.
 *  - `retryable: false` -> a definite "no" (validation, insufficient balance, …).
 */
export class HePaidError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'HePaidError';
  }
}

const DEFAULT_BASE_URL = 'https://hepaid-be-dev-14573850302.europe-west1.run.app/v1';
const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Thin, typed wrapper around the HePaid REST API.
 * The secret key is read from HEPAID_SECRET_KEY and only ever sent in the
 * Authorization header — it is never logged or returned to clients.
 */
@Injectable()
export class HePaidClient {
  private readonly logger = new Logger(HePaidClient.name);
  private readonly baseUrl: string;
  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.baseUrl = (config.get<string>('HEPAID_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.secretKey = config.get<string>('HEPAID_SECRET_KEY') ?? '';
    this.webhookSecret = config.get<string>('HEPAID_WEBHOOK_SECRET') ?? '';
    this.timeoutMs = Number(config.get<string>('HEPAID_TIMEOUT_MS') ?? 15000);
  }

  get configured(): boolean {
    return !!this.secretKey;
  }

  /** True when using a test key (hp_test_…): no real money can move. */
  get isTestMode(): boolean {
    return this.secretKey.startsWith('hp_test_');
  }

  // ---------- Banks ----------
  listBanks(currency = 'NGN') {
    return this.request<HePaidBank[]>('GET', `/banks?currency=${encodeURIComponent(currency)}`);
  }

  resolveAccount(bankCode: string, accountNumber: string, currency = 'NGN') {
    const q = new URLSearchParams({ currency, bankCode, accountNumber });
    return this.request<HePaidResolvedAccount>('GET', `/banks/resolve?${q}`);
  }

  getBalances() {
    return this.request<HePaidBalance[]>('GET', '/balances');
  }

  // ---------- Collection: virtual accounts ----------
  createVirtualAccount(
    body: {
      reference: string;
      customer: { email: string; name?: string | null; externalId?: string | null };
      accountName?: string | null;
      identity: { type: HePaidIdentityType; number: string };
      metadata?: Record<string, string>;
    },
    idempotencyKey: string,
  ) {
    return this.request<HePaidVirtualAccount>(
      'POST',
      '/virtual-accounts',
      { currency: 'NGN', ...body },
      idempotencyKey,
    );
  }

  getVirtualAccount(reference: string) {
    return this.request<HePaidVirtualAccount>('GET', `/virtual-accounts/${encodeURIComponent(reference)}`);
  }

  // ---------- Savings vault: customer wallets ----------
  createWallet(
    body: {
      reference: string;
      customer: { email: string; externalId: string; name?: string | null };
      identity: { type: HePaidIdentityType; number: string };
      accountName?: string | null;
      metadata?: Record<string, string>;
    },
    idempotencyKey: string,
  ) {
    return this.request<HePaidWallet>('POST', '/wallets', { currency: 'NGN', ...body }, idempotencyKey);
  }

  getWallet(reference: string) {
    return this.request<HePaidWallet>('GET', `/wallets/${encodeURIComponent(reference)}`);
  }

  /** Settles inside the request: a 200 means the money is already in the wallet. */
  creditWallet(
    walletReference: string,
    body: { reference: string; amount: number; narration: string; metadata?: Record<string, string> },
    idempotencyKey: string,
  ) {
    return this.request<HePaidWalletCredit>(
      'POST',
      `/wallets/${encodeURIComponent(walletReference)}/credits`,
      { currency: 'NGN', ...body },
      idempotencyKey,
    );
  }

  // ---------- Payouts: bank transfers ----------
  createTransfer(
    body: {
      reference: string;
      amount: number;
      narration: string;
      recipient: { bankCode: string; bankName?: string | null; accountNumber: string; accountName: string };
      metadata?: Record<string, string>;
    },
    idempotencyKey: string,
  ) {
    return this.request<HePaidTransfer>('POST', '/transfers', { currency: 'NGN', ...body }, idempotencyKey);
  }

  getTransfer(reference: string) {
    return this.request<HePaidTransfer>('GET', `/transfers/${encodeURIComponent(reference)}`);
  }

  // ---------- Test pay-ins: hosted checkout ----------
  createTransaction(
    body: {
      reference: string;
      amount: number;
      customer: { email: string; name?: string | null };
      description?: string;
      callbackUrl?: string | null;
      metadata?: Record<string, string>;
      channels?: string[];
      feeBearer?: 'Organization' | 'Customer';
    },
    idempotencyKey: string,
  ) {
    return this.request<HePaidTransaction>('POST', '/transactions', { currency: 'NGN', ...body }, idempotencyKey);
  }

  verifyTransaction(reference: string) {
    return this.request<HePaidTransaction>(
      'POST',
      `/transactions/${encodeURIComponent(reference)}/verify`,
      undefined,
      `verify-${reference}-${randomUUID()}`,
    );
  }

  // ---------- Webhooks ----------
  /**
   * Checks the `HePaid-Signature: t=<unix>,v1=<hex>` header:
   * HMAC-SHA256 over "<t>." + raw body bytes, keyed with the full whsec_ secret.
   * Rejects stale timestamps (replay protection).
   */
  verifyWebhookSignature(rawBody: Buffer | undefined, header: string | undefined, nowMs = Date.now()): boolean {
    if (!this.webhookSecret || !rawBody || !header) return false;
    const parts = Object.fromEntries(
      header.split(',').map((p) => {
        const i = p.indexOf('=');
        return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
      }),
    );
    const t = Number(parts.t);
    const v1 = parts.v1;
    if (!Number.isFinite(t) || !v1) return false;
    if (Math.abs(nowMs / 1000 - t) > WEBHOOK_TOLERANCE_SECONDS) return false;
    const expected = createHmac('sha256', this.webhookSecret)
      .update(Buffer.concat([Buffer.from(`${t}.`), rawBody]))
      .digest('hex');
    return safeEqual(expected, v1.toLowerCase());
  }

  // ---------- Plumbing ----------
  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    if (!this.secretKey) {
      throw new HePaidError('Payment provider is not configured (HEPAID_SECRET_KEY).', 503, 'not_configured', false);
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.secretKey}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['Idempotency-Key'] = idempotencyKey ?? randomUUID();

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Timeout or network failure: we do NOT know whether HePaid processed it.
      this.logger.warn(`HePaid ${method} ${path.split('?')[0]} unreachable: ${(err as Error).message}`);
      throw new HePaidError('Payment provider could not be reached.', 504, 'network_error', true);
    }

    const envelope = (await res.json().catch(() => null)) as HePaidEnvelope<T> | null;
    if (res.ok && envelope?.success && envelope.data !== null && envelope.data !== undefined) {
      return envelope.data;
    }

    const code = envelope?.error?.code ?? `http_${res.status}`;
    const message = envelope?.error?.message ?? `Payment provider request failed (${res.status}).`;
    const retryable = res.status >= 500 || res.status === 429 || code === 'idempotency_in_progress';
    this.logger.warn(`HePaid ${method} ${path.split('?')[0]} -> ${res.status} ${code}`);
    throw new HePaidError(message, res.status, code, retryable);
  }
}
