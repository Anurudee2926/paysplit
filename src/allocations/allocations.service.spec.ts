import { BadRequestException, ConflictException } from '@nestjs/common';
import { AllocationType } from '../generated/prisma/client';
import { AllocationsService } from './allocations.service';

function setup(overrides: Record<string, any> = {}) {
  const prisma: any = {
    wallet: { findFirst: jest.fn().mockResolvedValue({ id: 'w' }) },
    beneficiary: { findFirst: jest.fn().mockResolvedValue({ id: 'b' }) },
    allocationRule: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'r1', ...data })),
    },
    ...overrides,
  };
  return { prisma, service: new AllocationsService(prisma) };
}
const W = '8c1d0f0e-1111-4111-8111-111111111111';
const B = '8c1d0f0e-2222-4222-8222-222222222222';

describe('AllocationsService.create', () => {
  it('requires exactly one destination', async () => {
    const { service } = setup();
    await expect(
      service.create('u', { type: AllocationType.FIXED, value: '100', priority: 1 }),
    ).rejects.toThrow('exactly one');
    await expect(
      service.create('u', { walletId: W, beneficiaryId: B, type: AllocationType.FIXED, value: '100', priority: 1 }),
    ).rejects.toThrow('exactly one');
  });

  it('rejects destinations owned by someone else', async () => {
    const { service, prisma } = setup();
    prisma.wallet.findFirst.mockResolvedValue(null);
    await expect(
      service.create('u', { walletId: W, type: AllocationType.FIXED, value: '100', priority: 1 }),
    ).rejects.toThrow('Wallet not found');
    expect(prisma.wallet.findFirst).toHaveBeenCalledWith({ where: { id: W, userId: 'u' } });
  });

  it('rejects a second rule for the same destination', async () => {
    const { service, prisma } = setup();
    prisma.allocationRule.findFirst.mockResolvedValue({ id: 'existing' });
    await expect(
      service.create('u', { walletId: W, type: AllocationType.FIXED, value: '100', priority: 1 }),
    ).rejects.toThrow(ConflictException);
  });

  it('caps a single percentage at 100% and the active total at 100%', async () => {
    const { service, prisma } = setup();
    await expect(
      service.create('u', { walletId: W, type: AllocationType.PERCENTAGE, value: '10001', priority: 1 }),
    ).rejects.toThrow(BadRequestException);
    prisma.allocationRule.findMany.mockResolvedValue([{ value: 9500n }]);
    await expect(
      service.create('u', { walletId: W, type: AllocationType.PERCENTAGE, value: '600', priority: 2 }),
    ).rejects.toThrow('exceed 100%');
  });

  it('creates a valid rule with a bigint value', async () => {
    const { service, prisma } = setup();
    const rule = await service.create('u', { walletId: W, type: AllocationType.FIXED, value: '10000000', priority: 1 });
    expect(rule.value).toBe(10000000n);
    expect(prisma.allocationRule.create).toHaveBeenCalled();
  });
});

describe('AllocationsService.preview', () => {
  it('plans only the signed-in user\'s active rules', async () => {
    const { service, prisma } = setup();
    prisma.allocationRule.findMany.mockResolvedValue([
      { id: 'a', type: 'FIXED', value: 100000n, priority: 1, createdAt: new Date() },
    ]);
    const plan = await service.preview('u', 600000n);
    expect(prisma.allocationRule.findMany).toHaveBeenCalledWith({ where: { userId: 'u', isActive: true } });
    expect(plan.remaining).toBe(500000n);
  });
});
