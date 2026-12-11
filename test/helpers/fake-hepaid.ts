/**
 * An in-memory stand-in for the HePaid API used by integration tests, so the
 * money flows can be tested without network access. It honours Idempotency-Key
 * like the real API (same key -> same stored response) and records every call.
 */
export type TransferMode = 'pending' | 'succeed' | 'fail' | 'timeout' | 'server_error';

export class FakeHePaid {
  transferMode: TransferMode = 'pending';
  creditMode: 'ok' | 'timeout' | 'fail' = 'ok';
  /** Transfers HePaid actually created, by reference (a real duplicate would show up here). */
  readonly transfers = new Map<string, { status: string; amount: number; recipient: any; createCalls: number }>();
  readonly credits = new Map<string, { amount: number; calls: number }>();
  readonly idempotency = new Map<string, { status: number; body: unknown }>();
  readonly calls: { method: string; path: string; key?: string }[] = [];
  /** Didit sessions by session_id. Tests change `status` / `decision` to simulate the user finishing. */
  readonly diditSessions = new Map<
    string,
    { vendorData: string; workflowId: string; status: string; decision: object }
  >();

  reset() {
    this.transferMode = 'pending';
    this.creditMode = 'ok';
    this.transfers.clear();
    this.credits.clear();
    this.idempotency.clear();
    this.calls.length = 0;
    this.diditSessions.clear();
  }

  /** Use as the implementation of a jest.spyOn(globalThis, 'fetch'). */
  handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const path = url.pathname.replace(/^\/v1/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const key = headers.get('Idempotency-Key') ?? undefined;
    this.calls.push({ method, path, key });
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.hostname.includes('dojah')) return this.dojah(path, body);
    if (url.hostname.includes('didit')) return this.didit(method, url.pathname, body, headers);

    if (key && this.idempotency.has(key)) {
      const stored = this.idempotency.get(key)!;
      return json(stored.status, stored.body);
    }
    const store = (status: number, payload: unknown) => {
      if (key && status < 500) this.idempotency.set(key, { status, body: payload });
      return json(status, payload);
    };
    const ok = (data: unknown) => store(200, { success: true, data, error: null });
    const err = (status: number, code: string) =>
      store(status, { success: false, data: null, error: { code, message: code } });

    if (method === 'GET' && path === '/banks/resolve') {
      return ok({
        bankCode: url.searchParams.get('bankCode'),
        accountNumber: url.searchParams.get('accountNumber'),
        accountName: 'ADA OBI',
        bankName: 'GTBank',
      });
    }
    if (method === 'POST' && path === '/virtual-accounts') {
      return ok({
        id: `va_${body.reference}`,
        reference: body.reference,
        mode: 'Test',
        status: 'Active',
        currency: 'NGN',
        accountName: 'PaySplit/Ada',
        failureReason: null,
        accounts: [
          { bankCode: '999', bankName: 'Test Bank', accountNumber: '9900000001', accountName: 'PaySplit/Ada' },
        ],
      });
    }
    if (method === 'POST' && path === '/wallets') {
      return ok({
        id: `wal_${body.reference}`,
        reference: body.reference,
        status: 'Active',
        currency: 'NGN',
        fundingAccount: null,
        balance: { available: 0, inTransit: 0 },
        failureReason: null,
      });
    }
    let m = /^\/wallets\/([^/]+)\/credits$/.exec(path);
    if (method === 'POST' && m) {
      if (this.creditMode === 'timeout') throw new TypeError('fetch failed (simulated timeout)');
      if (this.creditMode === 'fail') return err(422, 'wallet_not_active');
      const existing = this.credits.get(body.reference);
      if (existing) return err(409, 'duplicate_reference');
      this.credits.set(body.reference, { amount: body.amount, calls: 1 });
      return ok({
        id: `cr_${body.reference}`,
        reference: body.reference,
        wallet: m[1],
        amount: body.amount,
        currency: 'NGN',
        createdAt: new Date().toISOString(),
      });
    }
    if (method === 'POST' && path === '/transfers') {
      if (this.transferMode === 'timeout') {
        // The provider DID create it, but our request timed out before the answer arrived.
        // Like the real API, the key now replays this response on a retry.
        if (!this.transfers.has(body.reference)) {
          this.transfers.set(body.reference, {
            status: 'Pending',
            amount: body.amount,
            recipient: body.recipient,
            createCalls: 1,
          });
          if (key)
            this.idempotency.set(key, {
              status: 200,
              body: { success: true, data: this.transferView(body.reference), error: null },
            });
        }
        throw new TypeError('fetch failed (simulated timeout)');
      }
      if (this.transferMode === 'server_error')
        return json(500, { success: false, data: null, error: { code: 'internal_error', message: 'boom' } });
      if (this.transferMode === 'fail') return err(422, 'insufficient_balance');
      const existing = this.transfers.get(body.reference);
      if (existing) {
        existing.createCalls++;
        return err(409, 'duplicate_reference');
      }
      const status = this.transferMode === 'succeed' ? 'Succeeded' : 'Pending';
      this.transfers.set(body.reference, { status, amount: body.amount, recipient: body.recipient, createCalls: 1 });
      return ok(this.transferView(body.reference));
    }
    m = /^\/transfers\/([^/]+)$/.exec(path);
    if (method === 'GET' && m) {
      return this.transfers.has(m[1]) ? ok(this.transferView(m[1])) : err(404, 'not_found');
    }
    return json(404, { success: false, data: null, error: { code: 'not_found', message: `${method} ${path}` } });
  };

  /** Minimal Dojah sandbox: a selfie starting with "NOTLIVE" fails liveness; NIN 00000000000 does not match. */
  private dojah(path: string, body: any): Response {
    if (path === '/api/v1/ml/liveness') {
      const live = !String(body.image).startsWith('NOTLIVE');
      return json(200, { entity: { liveness: { liveness_check: live, liveness_probability: live ? 98 : 3 } } });
    }
    if (path === '/api/v1/kyc/nin/verify' || path === '/api/v1/kyc/bvn/verify') {
      const id = body.nin ?? body.bvn;
      if (id === '99999999999') return json(404, { error: 'Identity not found' });
      const match = id !== '00000000000';
      return json(200, {
        entity: {
          firstname: 'ADA',
          surname: 'OBI',
          selfie_verification: { match, confidence_value: match ? 99.2 : 12 },
        },
      });
    }
    return json(404, { error: 'unknown' });
  }

  /** Minimal Didit v3: create a session, read its decision. Rejects a wrong API key like the real one. */
  private didit(method: string, path: string, body: any, headers: Headers): Response {
    if (headers.get('x-api-key') !== process.env.DIDIT_API_KEY) return json(401, { detail: 'Invalid API key' });
    if (method === 'POST' && path === '/v3/session/') {
      const id = `sess_${this.diditSessions.size + 1}_${Date.now()}`;
      this.diditSessions.set(id, {
        vendorData: body.vendor_data,
        workflowId: body.workflow_id,
        status: 'Not Started',
        decision: {},
      });
      return json(201, { session_id: id, url: `https://verify.didit.me/session/${id}`, status: 'Not Started' });
    }
    const m = /^\/v3\/session\/([^/]+)\/decision\/$/.exec(path);
    if (method === 'GET' && m) {
      const session = this.diditSessions.get(m[1]);
      if (!session) return json(404, { detail: 'Not found.' });
      return json(200, {
        session_id: m[1],
        status: session.status,
        vendor_data: session.vendorData,
        ...session.decision,
      });
    }
    return json(404, { detail: `${method} ${path}` });
  }

  transferView(reference: string) {
    const t = this.transfers.get(reference)!;
    return {
      id: `tr_${reference}`,
      reference,
      status: t.status,
      amount: t.amount,
      fee: 2500,
      currency: 'NGN',
      recipient: t.recipient,
      failureReason: t.status === 'Failed' ? 'Bank declined' : null,
      completedAt: null,
    };
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
