import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

process.env.JWT_SECRET = 'e2e-secret';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(sub: string, extra: object = {}, secret = 'e2e-secret') {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub,
    email: `${sub}@example.com`,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...extra,
  })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const WALLET_ID = '8c1d0f0e-1111-4111-8111-111111111111';

describe('PaySplit API (e2e, database mocked)', () => {
  let app: INestApplication;
  const users = new Map<string, any>();
  const prisma: any = {
    user: {
      findUnique: jest.fn(async ({ where }) => users.get(where.id) ?? null),
      upsert: jest.fn(async ({ create }) => { users.set(create.id, create); return create; }),
    },
    wallet: {
      findMany: jest.fn(async () => [{ id: WALLET_ID, name: 'Rent' }]),
      findFirst: jest.fn(async ({ where }) => (where.userId === 'alice' ? { id: where.id } : null)),
      create: jest.fn(async ({ data }) => ({ id: WALLET_ID, ...data })),
    },
    beneficiary: { findMany: jest.fn(async () => []), create: jest.fn(async ({ data }) => ({ id: 'b1', ...data })) },
    allocationRule: {
      findMany: jest.fn(async () => [{ id: 'r1', type: 'FIXED', value: 100000n, priority: 1, createdAt: new Date() }]),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => ({ id: 'r1', ...data })),
    },
    ledgerTransaction: { findMany: jest.fn(async () => [{ id: 't', entries: [{ amount: 5n }] }]) },
    salaryAccount: { findUnique: jest.fn(async () => null), create: jest.fn() },
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService).useValue(prisma).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => request(app.getHttpServer());
  const auth = (sub = 'alice') => ({ Authorization: `Bearer ${token(sub)}` });

  describe('authentication', () => {
    it('serves / and /health without a token', async () => {
      await http().get('/').expect(200).expect('Hello World!');
      await http().get('/health').expect(200, { status: 'ok' });
    });
    it.each(['/wallets', '/beneficiaries', '/allocations', '/ledger', '/salary-accounts', '/users/me'])(
      'rejects %s without a token',
      (path) => http().get(path).expect(401),
    );
    it('rejects a forged or expired token', async () => {
      await http().get('/wallets').set('Authorization', `Bearer ${token('alice', {}, 'wrong')}`).expect(401);
      await http().get('/wallets').set('Authorization', `Bearer ${token('alice', { exp: 1 })}`).expect(401);
      await http().get('/wallets').set('Authorization', 'Bearer garbage').expect(401);
    });
    it('ignores a userId query parameter and scopes to the token subject', async () => {
      await http().get('/wallets?userId=bob').set(auth('alice')).expect(200); // client-supplied id is ignored
      expect(prisma.wallet.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'alice' } }));
    });
    it('creates the profile row on first sight of a token', async () => {
      await http().get('/wallets').set(auth('carol')).expect(200);
      expect(users.get('carol')).toMatchObject({ id: 'carol', email: 'carol@example.com' });
    });
  });

  describe('validation', () => {
    it('rejects invalid wallet bodies', async () => {
      await http().post('/wallets').set(auth()).send({}).expect(400);
      await http().post('/wallets').set(auth()).send({ name: 'x' }).expect(400);
      await http().post('/wallets').set(auth()).send({ name: 'Rent', currency: 'USD' }).expect(400);
      await http().post('/wallets').set(auth()).send({ name: 'Rent', hack: true }).expect(400);
    });
    it('creates a wallet and defaults currency to NGN', async () => {
      const res = await http().post('/wallets').set(auth()).send({ name: 'Rent' }).expect(201);
      expect(res.body).toMatchObject({ name: 'Rent', currency: 'NGN', userId: 'alice' });
    });
    it('validates beneficiary account number and bank code', async () => {
      const ok = { accountName: 'Mum', accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' };
      await http().post('/beneficiaries').set(auth()).send({ ...ok, accountNumber: '123' }).expect(400);
      await http().post('/beneficiaries').set(auth()).send({ ...ok, bankCode: 'abc' }).expect(400);
      await http().post('/beneficiaries').set(auth()).send(ok).expect(201);
    });
    it('validates allocation rules', async () => {
      const base = { walletId: WALLET_ID, type: 'FIXED', value: '100000', priority: 1 };
      await http().post('/allocations').set(auth()).send({ ...base, value: '-5' }).expect(400);
      await http().post('/allocations').set(auth()).send({ ...base, priority: 11 }).expect(400);
      await http().post('/allocations').set(auth()).send({ ...base, type: 'PERCENTAGE', value: '10001' }).expect(400);
      await http().post('/allocations').set(auth()).send({ type: 'FIXED', value: '1', priority: 1 }).expect(400);
    });
    it('only lets a user target their own wallet', async () => {
      const body = { walletId: WALLET_ID, type: 'FIXED', value: '100000', priority: 1 };
      await http().post('/allocations').set(auth('mallory')).send(body).expect(400);
      await http().post('/allocations').set(auth('alice')).send(body).expect(201);
    });
  });

  describe('money serialisation', () => {
    it('returns BigInt columns as strings instead of crashing', async () => {
      const res = await http().get('/allocations').set(auth()).expect(200);
      expect(res.body[0].value).toBe('100000');
      const ledger = await http().get('/ledger').set(auth()).expect(200);
      expect(ledger.body[0].entries[0].amount).toBe('5');
    });
    it('previews a split without moving money', async () => {
      const res = await http().post('/allocations/preview').set(auth()).send({ salary: '600000' }).expect(201);
      expect(res.body).toMatchObject({ salary: '600000', totalAllocated: '100000', remaining: '500000', status: 'SUCCESSFUL' });
    });
  });

  describe('error mapping and ledger safety', () => {
    it('maps a unique-constraint violation to 409, not 500', async () => {
      prisma.wallet.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
      await http().post('/wallets').set(auth()).send({ name: 'Rent' }).expect(409);
    });
    it('hides internal errors', async () => {
      prisma.wallet.findMany.mockRejectedValueOnce(new Error('connection string leaked here'));
      const res = await http().get('/wallets').set(auth()).expect(500);
      expect(JSON.stringify(res.body)).not.toContain('leaked');
    });
    it('does not let clients write ledger entries', async () => {
      await http().post('/ledger').set(auth()).send({ reference: 'x', entries: [] }).expect(404);
    });
  });
});
