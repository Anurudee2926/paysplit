import { BadRequestException } from '@nestjs/common';
import { EntryDirection, LedgerTransactionType, TransactionStatus } from '../generated/prisma/client';
import { LedgerService } from './ledger.service';

const entries = (debit: bigint, credit: bigint) => [
  { accountType: 'COLLECTION', accountId: 's', direction: EntryDirection.DEBIT, amount: debit },
  { accountType: 'WALLET', accountId: 'w', direction: EntryDirection.CREDIT, amount: credit },
];
const input = (e: ReturnType<typeof entries>, userId = 'u') => ({
  userId,
  reference: 'R1',
  type: LedgerTransactionType.SAVINGS_CREDIT,
  entries: e,
});

describe('LedgerService', () => {
  const prisma: any = {
    ledgerTransaction: {
      create: jest.fn().mockImplementation(async (a) => a.data),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ledgerEntry: { groupBy: jest.fn() },
  };
  const service = new LedgerService(prisma);
  beforeEach(() => jest.clearAllMocks());

  it('rejects fewer than two entries, non-positive amounts and unbalanced entries', async () => {
    await expect(service.recordTransaction(input([entries(1n, 1n)[0]] as any))).rejects.toThrow('at least two');
    await expect(service.recordTransaction(input(entries(0n, 0n)))).rejects.toThrow('positive');
    await expect(service.recordTransaction(input(entries(100n, 90n)))).rejects.toThrow('not balanced');
    await expect(service.recordTransaction(input(entries(1n, 1n), ''))).rejects.toThrow(BadRequestException);
    expect(prisma.ledgerTransaction.create).not.toHaveBeenCalled();
  });

  it('records a balanced transaction as PENDING by default, with no completion time', async () => {
    await service.recordTransaction(input(entries(100n, 100n)));
    const data = prisma.ledgerTransaction.create.mock.calls[0][0].data;
    expect(data.status).toBe(TransactionStatus.PENDING);
    expect(data.completedAt).toBeNull();
    expect(data.entries.create).toHaveLength(2);
  });

  it('stamps completedAt when recorded as COMPLETED', async () => {
    await service.recordTransaction({ ...input(entries(5n, 5n)), status: TransactionStatus.COMPLETED });
    expect(prisma.ledgerTransaction.create.mock.calls[0][0].data.completedAt).toBeInstanceOf(Date);
  });

  it('derives the ledger balance from completed entries only', async () => {
    prisma.ledgerEntry.groupBy.mockResolvedValue([
      { direction: 'CREDIT', _sum: { amount: 500n } },
      { direction: 'DEBIT', _sum: { amount: 120n } },
    ]);
    expect(await service.getBalance('WALLET', 'w')).toBe(380n);
    expect(prisma.ledgerEntry.groupBy.mock.calls[0][0].where.transaction).toEqual({ status: { in: ['COMPLETED'] } });
  });

  it('treats pending outgoing money as unavailable', async () => {
    prisma.ledgerEntry.groupBy
      .mockResolvedValueOnce([
        { direction: 'CREDIT', _sum: { amount: 1000n } },
        { direction: 'DEBIT', _sum: { amount: 100n } },
      ])
      .mockResolvedValueOnce([
        { direction: 'CREDIT', _sum: { amount: 1000n } },
        { direction: 'DEBIT', _sum: { amount: 400n } }, // 100 completed + 300 pending
      ]);
    expect(await service.getAvailableBalance('COLLECTION', 's')).toEqual({
      ledger: 900n,
      available: 600n,
      pendingOut: 300n,
    });
  });

  it('only changes status from an allowed state (safe against duplicate callbacks)', async () => {
    prisma.ledgerTransaction.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await service.transition('t', [TransactionStatus.PENDING], TransactionStatus.COMPLETED)).toBe(false);
    expect(prisma.ledgerTransaction.updateMany.mock.calls[0][0].where).toEqual({
      id: 't',
      status: { in: ['PENDING'] },
    });
  });
});
