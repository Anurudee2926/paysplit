import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface BytidKycRequest {
  id: string;
  reference: string;
  status: 'pending' | 'completed' | 'expired';
  outcome:
    | 'verified'
    | 'face_mismatch'
    | 'face_unavailable'
    | 'not_found'
    | 'liveness_failed'
    | 'error'
    | 'document_rejected'
    | 'document_mismatch'
    | null;
  id_type?: string;
  id_number?: string;
  url?: string;
  verification?: {
    id?: string;
    status?: string;
    face_match?: {
      status?: string;
      score?: number;
      liveness?: string;
    } | null;
  } | null;
  liveness?: {
    id?: string;
    status?: string;
    score?: number;
  } | null;
  completed_at?: string | null;
}

interface BytidEnvelope<T> {
  success: boolean;
  data?: T;
  error?: {
    code?: string;
    message?: string;
  };
}

@Injectable()
export class BytidClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(config: ConfigService) {
    this.baseUrl = (
      config.get<string>('BYTID_BASE_URL') ??
      'https://api.bytid.com/v1'
    ).replace(/\/+$/, '');

    this.apiKey = config.get<string>('BYTID_API_KEY') ?? '';
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException(
        'KYC provider is not configured',
      );
    }

    let response: Response;

    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...init.headers,
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new BadGatewayException(
        'Unable to connect to the KYC provider',
      );
    }

    const body = (await response.json().catch(() => null)) as
      | BytidEnvelope<T>
      | null;

    if (!response.ok || !body?.success || body.data === undefined) {
      throw new BadGatewayException(
        body?.error?.message ??
          `KYC provider request failed: ${response.status}`,
      );
    }

    return body.data;
  }

  createKycRequest(input: {
    reference: string;
    idType: 'bvn' | 'nin';
    customerName: string;
    customerEmail: string;
    redirectUrl: string;
  }) {
    return this.request<BytidKycRequest>('/kyc/requests', {
      method: 'POST',
      body: JSON.stringify({
        reference: input.reference,

        // Exactly one identifier, as required by PaySplit.
        id_types: [input.idType],

        customer_name: input.customerName,
        customer_email: input.customerEmail,
        redirect_url: input.redirectUrl,
        require_document: false,
      }),
    });
  }

  getKycRequest(id: string) {
    return this.request<BytidKycRequest>(
      `/kyc/requests/${encodeURIComponent(id)}`,
    );
  }
}