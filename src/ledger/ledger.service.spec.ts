import { BadRequestException } from '@nestjs/common';
import { EntryDirection, TransactionStatus } from '../generated/prisma/client';
import { LedgerService } from './ledger.service';

const entries = (debit: bigint, credit: bigint) => [
  { accountType: 'SALARY_ACCOUNT', accountId: 's', direction: EntryDirection.DEBIT, amount: debit },
  { accountType: 'WALLET', accountId: 'w', direction: EntryDirection.CREDIT, amount: credit },
];

describe('LedgerService', () => {
  const prisma: any = {
    ledgerTransaction: { create: jest.fn().mockImplementation(async (a) => a.data), findMany: jest.fn() },
    ledgerEntry: { groupBy: jest.fn() },
  };
  const service = new LedgerService(prisma);
  beforeEach(() => jest.clearAllMocks());

  it('rejects fewer than two entries, non-positive amounts and unbalanced entries', async () => {
    await expect(service.recordTransaction('u', 'R1', [entries(1n, 1n)[0]])).rejects.toThrow('at least two');
    await expect(service.recordTransaction('u', 'R1', entries(0n, 0n))).rejects.toThrow('positive');
    await expect(service.recordTransaction('u', 'R1', entries(100n, 90n))).rejects.toThrow('not balanced');
    await expect(service.recordTransaction('', 'R1', entries(1n, 1n))).rejects.toThrow(BadRequestException);
    expect(prisma.ledgerTransaction.create).not.toHaveBeenCalled();
  });

  it('records a balanced transaction as PENDING by default', async () => {
    await service.recordTransaction('u', 'R1', entries(100n, 100n));
    const data = prisma.ledgerTransaction.create.mock.calls[0][0].data;
    expect(data.status).toBe(TransactionStatus.PENDING);
    expect(data.entries.create).toHaveLength(2);
  });

  it('derives balance as credits minus debits over completed entries only', async () => {
    prisma.ledgerEntry.groupBy.mockResolvedValue([
      { direction: 'CREDIT', _sum: { amount: 500n } },
      { direction: 'DEBIT', _sum: { amount: 120n } },
    ]);
    expect(await service.getBalance('WALLET', 'w')).toBe(380n);
    expect(prisma.ledgerEntry.groupBy.mock.calls[0][0].where.transaction).toEqual({ status: 'COMPLETED' });
  });
});
