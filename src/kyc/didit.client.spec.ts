import { BadGatewayException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import {
  allApproved,
  canonicalJson,
  checksFailed,
  checksPassed,
  DiditClient,
  findIdentityNumber,
  firstScore,
} from './didit.client';

const SECRET = 'whsec_unit_test_secret';
const config = (values: Record<string, string>) => new ConfigService(values);
const client = () =>
  new DiditClient(config({ DIDIT_API_KEY: 'key_123', DIDIT_WORKFLOW_ID: 'wf_1', DIDIT_WEBHOOK_SECRET: SECRET }));
const hmac = (data: string) => createHmac('sha256', SECRET).update(data).digest('hex');

describe('canonicalJson (Didit X-Signature-V2 input)', () => {
  it('sorts keys at every level, keeps array order, has no spaces', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'é' } })).toBe(
      '{"a":{"c":"é","d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });
  it('writes whole floats as integers (100.0 -> 100)', () => {
    expect(canonicalJson(JSON.parse('{"score":100.0,"other":88.5}'))).toBe('{"other":88.5,"score":100}');
  });
});

describe('DiditClient.verifyWebhook', () => {
  const event = { webhook_type: 'status.updated', session_id: 's1', status: 'Approved', decision: { b: 1, a: 2 } };
  const raw = Buffer.from(JSON.stringify(event, null, 2)); // Didit's bytes may have any spacing
  const now = Date.now();
  const ts = String(Math.floor(now / 1000));

  it('accepts a correct X-Signature-V2 (canonical JSON)', () => {
    expect(client().verifyWebhook(raw, { 'x-timestamp': ts, 'x-signature-v2': hmac(canonicalJson(event)) }, now)).toBe(
      true,
    );
  });
  it('accepts a correct X-Signature (exact raw bytes)', () => {
    expect(client().verifyWebhook(raw, { 'x-timestamp': ts, 'x-signature': hmac(raw.toString()) }, now)).toBe(true);
  });
  it('accepts the previous secret header during a rotation', () => {
    expect(
      client().verifyWebhook(raw, { 'x-timestamp': ts, 'x-signature-v2-previous': hmac(canonicalJson(event)) }, now),
    ).toBe(true);
  });
  it('rejects a wrong signature, a changed body, or no signature', () => {
    const c = client();
    expect(c.verifyWebhook(raw, { 'x-timestamp': ts, 'x-signature-v2': 'a'.repeat(64) }, now)).toBe(false);
    const tampered = Buffer.from(JSON.stringify({ ...event, status: 'Declined' }));
    expect(c.verifyWebhook(tampered, { 'x-timestamp': ts, 'x-signature-v2': hmac(canonicalJson(event)) }, now)).toBe(
      false,
    );
    expect(c.verifyWebhook(raw, { 'x-timestamp': ts }, now)).toBe(false);
  });
  it('rejects a timestamp older than 5 minutes (replayed message) or missing', () => {
    const old = String(Math.floor(now / 1000) - 301);
    expect(client().verifyWebhook(raw, { 'x-timestamp': old, 'x-signature-v2': hmac(canonicalJson(event)) }, now)).toBe(
      false,
    );
    expect(client().verifyWebhook(raw, { 'x-signature-v2': hmac(canonicalJson(event)) }, now)).toBe(false);
  });
  it('rejects everything when no webhook secret is configured', () => {
    const noSecret = new DiditClient(config({ DIDIT_API_KEY: 'k', DIDIT_WORKFLOW_ID: 'w' }));
    expect(noSecret.verifyWebhook(raw, { 'x-timestamp': ts, 'x-signature-v2': hmac(canonicalJson(event)) }, now)).toBe(
      false,
    );
  });
});

describe('DiditClient API calls', () => {
  let fetchSpy: jest.SpyInstance;
  afterEach(() => fetchSpy?.mockRestore());
  const reply = (status: number, body: unknown) =>
    (fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status })));

  it('creates a session with our workflow, user id and API key', async () => {
    reply(201, { session_id: 's1', url: 'https://verify.didit.me/session/s1', status: 'Not Started' });
    const session = await client().createSession({
      vendorData: 'user-1',
      callback: 'https://app/done',
      email: 'a@b.co',
    });
    expect(session.url).toContain('s1');
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://verification.didit.me/v3/session/');
    expect(new Headers(init.headers).get('x-api-key')).toBe('key_123');
    expect(JSON.parse(init.body as string)).toEqual({
      workflow_id: 'wf_1',
      vendor_data: 'user-1',
      callback: 'https://app/done',
      contact_details: { email: 'a@b.co' },
    });
  });
  it('turns provider errors into clear API errors', async () => {
    reply(401, { detail: 'Invalid API key' });
    await expect(client().getDecision('s1')).rejects.toBeInstanceOf(BadGatewayException);
    reply(400, { detail: 'workflow_id is invalid' });
    await expect(client().createSession({ vendorData: 'u' })).rejects.toThrow(BadRequestException);
    fetchSpy.mockRestore();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(client().getDecision('s1')).rejects.toBeInstanceOf(BadGatewayException);
  });
  it('refuses to call Didit when not configured', async () => {
    await expect(new DiditClient(config({})).getDecision('s1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('decision helpers', () => {
  it('allApproved needs a non-empty list where every item is approved', () => {
    expect(allApproved([{ status: 'Approved' }, { status: 'APPROVED' }])).toBe(true);
    expect(allApproved([{ status: 'Approved' }, { status: 'Declined' }])).toBe(false);
    expect(allApproved([])).toBe(false);
    expect(allApproved(undefined)).toBe(false);
  });
  it('checksPassed falls back to the overall result only when the list is missing', () => {
    expect(checksPassed(undefined, true)).toBe(true);
    expect(checksPassed([{ status: 'Declined' }], true)).toBe(false);
    expect(checksFailed(undefined)).toBe(false);
    expect(checksFailed([{ status: 'In Review' }])).toBe(true);
  });
  it('firstScore and findIdentityNumber read the decision safely', () => {
    expect(firstScore([{ status: 'Approved' }, { status: 'Approved', score: 91 }])).toBe(91);
    expect(firstScore(undefined)).toBeUndefined();
    expect(
      findIdentityNumber({ session_id: 's', status: 'Approved', id_verifications: [{ document_number: 'A1234567' }] }),
    ).toBeUndefined();
    expect(
      findIdentityNumber({
        session_id: 's',
        status: 'Approved',
        id_verifications: [{ document_number: '70123456789' }],
      }),
    ).toBe('70123456789');
  });
});
