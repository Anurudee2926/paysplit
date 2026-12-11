import './helpers/env';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { KycService } from '../src/kyc/kyc.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SplitScheduleService } from '../src/splits/split-schedule.service';
import { SplitsService } from '../src/splits/splits.service';
import { setupApp } from '../src/setup-app';
import { TransfersService } from '../src/transfers/transfers.service';
import { FakeHePaid } from './helpers/fake-hepaid';
import { resetDatabase, TEST_DATABASE_URL } from './helpers/test-db';

/**
 * End-to-end money flows against a REAL PostgreSQL database, with the payment
 * provider replaced by an in-memory fake. Skipped unless TEST_DATABASE_URL is set.
 */
const suite = TEST_DATABASE_URL ? describe : describe.skip;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(sub: string, email: string) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600, user_metadata: { first_name: 'Ada', last_name: 'Obi' } })}`;
  return `${body}.${createHmac('sha256', process.env.JWT_SECRET!).update(body).digest('base64url')}`;
}
async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

suite('PaySplit money flows (real Postgres, fake HePaid)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const fake = new FakeHePaid();
  let fetchSpy: jest.SpyInstance;
  const ID_NUMBER = '12345678901';

  let baseUrl: string;
  const http = () => request(baseUrl);

  function webhook(event: object, secret = process.env.HEPAID_WEBHOOK_SECRET!) {
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return http()
      .post('/webhooks/hepaid')
      .set('Content-Type', 'application/json')
      .set('HePaid-Signature', `t=${t},v1=${v1}`)
      .send(body);
  }

  /** Signed-up, KYC-verified user with a collection account, one wallet, one beneficiary and two rules. */
  async function setupUser(opts: { verified?: boolean; rules?: boolean } = {}) {
    const id = randomUUID();
    const email = `${id.slice(0, 8)}@example.com`;
    const auth = { Authorization: `Bearer ${token(id, email)}` };
    await http().get('/users/me').set(auth).expect(200);
    if (opts.verified !== false) {
      await prisma.user.update({
        where: { id },
        data: {
          kycStatus: 'VERIFIED',
          identityType: 'NIN',
          identityNumberHash: app.get(KycService).hashIdentity(ID_NUMBER),
        },
      });
      await http()
        .post('/collection-account')
        .set(auth)
        .set('Idempotency-Key', `prov-${id}`)
        .send({ idType: 'NIN', idNumber: ID_NUMBER })
        .expect(200);
    }
    const wallet = (await http().post('/wallets').set(auth).send({ name: 'Savings' }).expect(201)).body;
    const ben = (
      await http()
        .post('/beneficiaries')
        .set(auth)
        .send({ accountNumber: '0123456789', bankCode: '058', nickname: 'Mum' })
        .expect(201)
    ).body;
    if (opts.rules !== false) {
      await http()
        .post('/split-rules')
        .set(auth)
        .send({ walletId: wallet.id, type: 'PERCENTAGE', value: '1000', priority: 1 })
        .expect(201);
      await http()
        .post('/split-rules')
        .set(auth)
        .send({ beneficiaryId: ben.id, type: 'FIXED', value: '10000000', priority: 2 })
        .expect(201);
    }
    return { id, auth, wallet, ben };
  }

  function payIn(userId: string, amount: number, reference = `tx_${randomUUID()}`, eventId = `evt_${randomUUID()}`) {
    return webhook({
      id: eventId,
      type: 'virtual_account.credited',
      createdAt: new Date().toISOString(),
      mode: 'Test',
      data: {
        transaction: {
          id: `id_${reference}`,
          reference,
          status: 'Succeeded',
          amount,
          amountPaid: amount,
          fee: 0,
          feeBearer: 'Customer',
          currency: 'NGN',
          metadata: null,
          checkoutUrl: null,
          sender: { accountName: 'ACME LTD', accountNumber: '1234567890', bankCode: '058' },
        },
        virtualAccount: { id: `va_ps_va_${userId}`, reference: `ps_va_${userId}` },
      },
    });
  }

  const transferEvent = (
    reference: string,
    status: 'Succeeded' | 'Failed' | 'Reversed',
    eventId = `evt_${randomUUID()}`,
  ) => ({
    id: eventId,
    type: `transfer.${status.toLowerCase()}`,
    createdAt: new Date().toISOString(),
    mode: 'Test',
    data: {
      id: `tr_${reference}`,
      reference,
      status,
      amount: 1,
      fee: 2500,
      currency: 'NGN',
      failureReason: status === 'Succeeded' ? null : 'Bank said no',
    },
  });

  const latestRun = (userId: string) =>
    prisma.splitRun.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: { items: { include: { transfers: true } } },
    });
  const balances = async (auth: Record<string, string>) => (await http().get('/balances').set(auth).expect(200)).body;

  beforeAll(async () => {
    await resetDatabase(TEST_DATABASE_URL!);
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(fake.handle as typeof fetch);
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true, logger: ['error'] });
    setupApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    fetchSpy?.mockRestore();
    await app?.close();
  });
  beforeEach(() => fake.reset());

  it('pay-in -> automatic split: savings settle at once, the bank transfer completes on its webhook', async () => {
    const u = await setupUser();
    await payIn(u.id, 60_000_000).expect(200);

    const run = await waitFor(
      () => latestRun(u.id),
      (r) => !!r && r.items.every((i) => i.transfers.every((t) => t.status !== 'PENDING')),
    );
    expect(run!.trigger).toBe('PAY_IN');
    expect(run!.amount).toBe(60_000_000n);
    expect(run!.totalAllocated).toBe(16_000_000n);
    expect(run!.remaining).toBe(44_000_000n);
    const [save, mum] = run!.items.sort((a, b) => a.priority - b.priority);
    expect(save.transfers[0].status).toBe('SUCCEEDED'); // wallet credit settles synchronously
    expect(mum.transfers[0].status).toBe('SUBMITTED'); // waiting for the bank

    await webhook(transferEvent(mum.transfers[0].reference, 'Succeeded')).expect(200);
    expect((await latestRun(u.id))!.status).toBe('COMPLETED');

    const bal = await balances(u.auth);
    expect(bal.collection).toEqual({ ledger: '44000000', available: '44000000', pendingOut: '0' });
    expect(bal.wallets[0].balance).toBe('6000000');
    expect(bal.reconciliation.balanced).toBe(true);
    const notes = (await http().get('/notifications').set(u.auth).expect(200)).body.items.map((n: any) => n.type);
    expect(notes).toEqual(expect.arrayContaining(['PAYIN_RECEIVED', 'SPLIT_COMPLETED']));
  });

  it('counts the same pay-in only once, however many times it is delivered', async () => {
    const u = await setupUser({ rules: false });
    const ref = `tx_${randomUUID()}`;
    await payIn(u.id, 5_000_000, ref, 'evt_dup_1').expect(200);
    const again = await payIn(u.id, 5_000_000, ref, 'evt_dup_1').expect(200); // same event id
    expect(again.body.duplicate).toBe(true);
    await payIn(u.id, 5_000_000, ref, 'evt_dup_2').expect(200); // new event id, same transaction
    expect(await prisma.payIn.count({ where: { userId: u.id } })).toBe(1);
    expect((await balances(u.auth)).collection.ledger).toBe('5000000');
  });

  it('never runs the same pay cycle twice, even when triggered concurrently', async () => {
    const u = await setupUser({ rules: false });
    await http()
      .put('/split-schedule')
      .set(u.auth)
      .send({ autoSplitOnPayIn: false, frequency: 'MONTHLY', dayOfMonth: 25 })
      .expect(200);
    await payIn(u.id, 1_000_000).expect(200);
    await http()
      .post('/split-rules')
      .set(u.auth)
      .send({ walletId: u.wallet.id, type: 'PERCENTAGE', value: '5000', priority: 1 })
      .expect(201);

    const splits = app.get(SplitsService);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        splits.run({ userId: u.id, trigger: 'SCHEDULED', cycleKey: 'schedule:2026-12-25', dispatch: 'await' }),
      ),
    );
    expect(await prisma.splitRun.count({ where: { userId: u.id, cycleKey: 'schedule:2026-12-25' } })).toBe(1);

    // The scheduler path: two workers ticking at the same moment run a due schedule once.
    await prisma.splitSchedule.update({
      where: { userId: u.id },
      data: { nextRunAt: new Date('2027-01-25T08:00:00Z'), enabled: true },
    });
    await prisma.$executeRaw`UPDATE "SplitSchedule" SET "nextRunAt" = now() - interval '1 minute' WHERE "userId" = ${u.id}`;
    const schedules = app.get(SplitScheduleService);
    await Promise.all([schedules.runDue(), schedules.runDue()]);
    expect(await prisma.splitRun.count({ where: { userId: u.id, trigger: 'SCHEDULED' } })).toBe(2); // the 2026-12-25 run + exactly one new one
    // 50% of 1,000,000 then 50% of the remaining 500,000 (scheduled runs dispatch in the background)
    const bal = await waitFor(
      () => balances(u.auth),
      (b) => b.wallets[0].balance === '750000',
    );
    expect(bal.wallets[0].balance).toBe('750000');
    expect(bal.collection.available).toBe('250000');
  });

  it('never spends the same balance twice when manual runs race', async () => {
    const u = await setupUser({ rules: false });
    await http().put('/split-schedule').set(u.auth).send({ autoSplitOnPayIn: false }).expect(200);
    await payIn(u.id, 100_000).expect(200);
    await http()
      .post('/split-rules')
      .set(u.auth)
      .send({ walletId: u.wallet.id, type: 'FIXED', value: '80000', priority: 1 })
      .expect(201);

    const results = await Promise.all(
      [1, 2, 3].map((i) => http().post('/splits/run').set(u.auth).set('Idempotency-Key', `race-${u.id}-${i}`).send({})),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const runs = await prisma.splitRun.findMany({ where: { userId: u.id, trigger: 'MANUAL' } });
    expect(runs.reduce((s, r) => s + r.totalAllocated, 0n)).toBe(80_000n); // only ONE run could fund the rule
    const bal = await balances(u.auth);
    expect(bal.wallets[0].balance).toBe('80000');
    expect(bal.collection.available).toBe('20000');
  });

  it('replays an idempotent request instead of running it again', async () => {
    const u = await setupUser({ rules: false });
    await http().put('/split-schedule').set(u.auth).send({ autoSplitOnPayIn: false }).expect(200);
    await payIn(u.id, 500_000).expect(200);
    const first = await http()
      .post('/splits/run')
      .set(u.auth)
      .set('Idempotency-Key', 'same-key-123')
      .send({})
      .expect(201);
    const second = await http()
      .post('/splits/run')
      .set(u.auth)
      .set('Idempotency-Key', 'same-key-123')
      .send({})
      .expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    await http()
      .post('/splits/run')
      .set(u.auth)
      .set('Idempotency-Key', 'same-key-123')
      .send({ amount: '100' })
      .expect(422);
    await http().post('/splits/run').set(u.auth).send({}).expect(400); // key is required
  });

  it('a timed-out transfer is never sent as a second payment; reconciliation settles it', async () => {
    const u = await setupUser();
    fake.transferMode = 'timeout';
    await payIn(u.id, 60_000_000).expect(200);
    const run = await waitFor(
      () => latestRun(u.id),
      (r) => !!r?.items.some((i) => i.transfers.some((t) => t.status === 'SUBMITTED' && t.failureReason)),
    );
    const t = run!.items.find((i) => i.destinationType === 'BENEFICIARY')!.transfers[0];
    expect(t.status).toBe('SUBMITTED'); // NOT failed: the outcome is unknown
    expect((await balances(u.auth)).collection.available).toBe('44000000'); // money stays reserved

    fake.transferMode = 'succeed';
    await prisma.$executeRaw`UPDATE "Transfer" SET "updatedAt" = now() - interval '10 minutes' WHERE id = ${t.id}`;
    const transfers = app.get(TransfersService);
    await transfers.reconcile(); // re-sends with the SAME key -> provider replays, no new payment
    fake.transfers.get(t.reference)!.status = 'Succeeded';
    await prisma.$executeRaw`UPDATE "Transfer" SET "updatedAt" = now() - interval '10 minutes' WHERE id = ${t.id}`;
    await transfers.reconcile(); // asks the provider for the status
    expect((await prisma.transfer.findUnique({ where: { id: t.id } }))!.status).toBe('SUCCEEDED');
    expect(fake.transfers.get(t.reference)!.createCalls).toBe(1);
    expect([...fake.transfers.keys()].filter((r) => r.startsWith(t.reference.slice(0, -2)))).toHaveLength(1);
  });

  it('a failed transfer frees the money; retry makes ONE new attempt and the beneficiary is paid once', async () => {
    const u = await setupUser();
    fake.transferMode = 'fail';
    await payIn(u.id, 60_000_000).expect(200);
    const run = await waitFor(
      () => latestRun(u.id),
      (r) => !!r?.items.every((i) => i.transfers.every((t) => ['SUCCEEDED', 'FAILED'].includes(t.status))),
    );
    const failed = run!.items.find((i) => i.destinationType === 'BENEFICIARY')!.transfers[0];
    expect(failed.status).toBe('FAILED');
    expect(run!.status).toBe('PARTIALLY_COMPLETED');
    expect((await balances(u.auth)).collection.available).toBe('54000000'); // the 100,000 came back

    fake.transferMode = 'succeed';
    const [a, b] = await Promise.all([
      http().post(`/transfers/${failed.id}/retry`).set(u.auth).set('Idempotency-Key', `retry-a-${failed.id}`),
      http().post(`/transfers/${failed.id}/retry`).set(u.auth).set('Idempotency-Key', `retry-b-${failed.id}`),
    ]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([201, 409]);
    const retried = (a.status === 201 ? a : b).body;
    expect(retried.attempt).toBe(2);
    expect(retried.status).toBe('SUCCEEDED');
    expect((await latestRun(u.id))!.status).toBe('COMPLETED');
    await http()
      .post(`/transfers/${retried.id}/retry`)
      .set(u.auth)
      .set('Idempotency-Key', `retry-c-${failed.id}`)
      .expect(409);

    const paid = (await http().get(`/beneficiaries/${u.ben.id}`).set(u.auth).expect(200)).body.totalPaid;
    expect(paid).toBe('10000000');
    expect((await balances(u.auth)).collection.available).toBe('44000000');
  });

  it('a reversal after success returns the money with a new balancing ledger entry', async () => {
    const u = await setupUser();
    fake.transferMode = 'succeed';
    await payIn(u.id, 60_000_000).expect(200);
    const run = await waitFor(
      () => latestRun(u.id),
      (r) => r?.status === 'COMPLETED',
    );
    const t = run!.items.find((i) => i.destinationType === 'BENEFICIARY')!.transfers[0];

    await webhook(transferEvent(t.reference, 'Reversed')).expect(200);
    await webhook(transferEvent(t.reference, 'Reversed')).expect(200); // duplicate, different event id
    expect((await prisma.transfer.findUnique({ where: { id: t.id } }))!.status).toBe('REVERSED');
    expect(await prisma.ledgerTransaction.count({ where: { userId: u.id, type: 'TRANSFER_REVERSAL' } })).toBe(1);
    const bal = await balances(u.auth);
    expect(bal.collection.available).toBe('54000000');
    expect(bal.reconciliation.balanced).toBe(true);
    expect((await http().get(`/beneficiaries/${u.ben.id}`).set(u.auth)).body.totalPaid).toBe('0');
  });

  it('keeps the ledger append-only at the database level', async () => {
    await expect(prisma.$executeRaw`UPDATE "LedgerEntry" SET "amount" = 1`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM "LedgerEntry"`).rejects.toThrow(/append-only/);
  });

  it('blocks disbursement and applies tier limits for unverified users', async () => {
    const u = await setupUser({ verified: false, rules: false });
    await http().post('/splits/run').set(u.auth).set('Idempotency-Key', `blocked-${u.id}`).send({}).expect(403);
    await http()
      .post('/collection-account')
      .set(u.auth)
      .set('Idempotency-Key', `prov2-${u.id}`)
      .send({ idType: 'NIN', idNumber: ID_NUMBER })
      .expect(403);
    const limits = (await http().get('/users/me/limits').set(u.auth).expect(200)).body;
    expect(limits).toMatchObject({ tier: 'TIER_0_UNVERIFIED', canDisburse: false, maxWallets: 3 });
    await http().post('/wallets').set(u.auth).send({ name: 'Two' }).expect(201);
    await http().post('/wallets').set(u.auth).send({ name: 'Three' }).expect(201);
    await http().post('/wallets').set(u.auth).send({ name: 'Four' }).expect(403);
  });

  it('never shows one user another user’s data', async () => {
    const alice = await setupUser({ rules: false });
    const bob = await setupUser({ rules: false });
    await http().get(`/wallets/${alice.wallet.id}`).set(bob.auth).expect(404);
    await http().get(`/beneficiaries/${alice.ben.id}`).set(bob.auth).expect(404);
    await http()
      .post('/split-rules')
      .set(bob.auth)
      .send({ walletId: alice.wallet.id, type: 'FIXED', value: '100', priority: 1 })
      .expect(400);
    await http().get(`/statements?account=wallet:${alice.wallet.id}`).set(bob.auth).expect(404);
    await http().get('/wallets').expect(401);
  });

  it('rejects forged or replayed webhooks', async () => {
    const event = { id: 'evt_forged', type: 'ping', createdAt: new Date().toISOString(), mode: 'Test', data: {} };
    await webhook(event, 'whsec_wrong').expect(401);
    await http().post('/webhooks/hepaid').send(event).expect(401);
    await webhook(event).expect(200);
  });

  it('produces receipts and statements that add up', async () => {
    const u = await setupUser();
    fake.transferMode = 'succeed';
    await payIn(u.id, 60_000_000).expect(200);
    await waitFor(
      () => latestRun(u.id),
      (r) => r?.status === 'COMPLETED',
    );

    const st = (await http().get('/statements?account=collection').set(u.auth).expect(200)).body;
    expect(st.openingBalance).toBe('0');
    expect(st.totalIn).toBe('60000000');
    expect(st.totalOut).toBe('16000000');
    expect(st.closingBalance).toBe('44000000');
    const csv = await http().get('/statements?account=collection&format=csv').set(u.auth).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('440000.00');

    const tx = (await http().get('/transactions?type=BANK_TRANSFER').set(u.auth).expect(200)).body.items[0];
    const receipt = (await http().get(`/transactions/${tx.id}/receipt`).set(u.auth).expect(200)).body;
    expect(receipt).toMatchObject({ amount: '10000000', amountFormatted: '₦100,000.00', status: 'COMPLETED' });
    expect(receipt.transfer.recipient.accountNumber).toBe('******6789');
    const html = await http().get(`/transactions/${tx.id}/receipt?format=html`).set(u.auth).expect(200);
    expect(html.text).toContain('₦100,000.00');
  });

  it('KYC: liveness + face match verifies the user, stores no raw ID, and blocks reuse of an identity', async () => {
    const selfie = 'A'.repeat(200);
    const u = await setupUser({ verified: false, rules: false });
    // A selfie that fails liveness is rejected without a face match.
    const notLive = await http()
      .post('/kyc/verify')
      .set(u.auth)
      .send({ idType: 'NIN', idNumber: '70123456789', selfieImage: 'NOTLIVE' + selfie })
      .expect(200);
    expect(notLive.body).toMatchObject({ status: 'REJECTED', livenessStatus: 'REJECTED' });
    // An unknown ID number: liveness passed, identity rejected.
    const unknown = await http()
      .post('/kyc/verify')
      .set(u.auth)
      .send({ idType: 'NIN', idNumber: '99999999999', selfieImage: selfie })
      .expect(200);
    expect(unknown.body).toMatchObject({ status: 'REJECTED', livenessStatus: 'VERIFIED', identityStatus: 'REJECTED' });

    const ok = await http()
      .post('/kyc/verify')
      .set(u.auth)
      .send({ idType: 'NIN', idNumber: '70123456789', selfieImage: selfie })
      .expect(200);
    expect(ok.body).toMatchObject({
      status: 'VERIFIED',
      livenessStatus: 'VERIFIED',
      identityStatus: 'VERIFIED',
      identityNumberMasked: '701*****789',
    });
    const me = (await http().get('/users/me').set(u.auth).expect(200)).body;
    expect(me).toMatchObject({ kycStatus: 'VERIFIED', identityNumberMasked: '701*****789' });
    expect(JSON.stringify(me)).not.toContain('70123456789');
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(dbUser.identityNumberHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await http().get('/users/me/limits').set(u.auth)).body.tier).toBe('TIER_1_VERIFIED');
    await http()
      .post('/kyc/verify')
      .set(u.auth)
      .send({ idType: 'NIN', idNumber: '70123456789', selfieImage: selfie })
      .expect(409);

    // The collection account must use the SAME identity that was verified.
    await http()
      .post('/collection-account')
      .set(u.auth)
      .set('Idempotency-Key', `wrong-id-${u.id}`)
      .send({ idType: 'NIN', idNumber: '11111111111' })
      .expect(400);

    const other = await setupUser({ verified: false, rules: false });
    await http()
      .post('/kyc/verify')
      .set(other.auth)
      .send({ idType: 'NIN', idNumber: '70123456789', selfieImage: selfie })
      .expect(409);
    const audit = (await http().get('/audit-logs').set(u.auth)).body.items.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['kyc.started', 'kyc.completed']));
    expect((await prisma.auditLog.findFirst({ where: { userId: u.id, action: 'kyc.completed' } }))!.ip).toBeTruthy();
  });
});
