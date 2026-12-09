
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntryDirection, TransactionStatus } from '../generated/prisma/client';

describe('LedgerService', () => {
  let service: LedgerService;

  const mockPrisma = {
    $transaction: jest.fn(),
    ledgerTransaction: {
      findMany: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LedgerService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<LedgerService>(LedgerService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('recordTransaction', () => {
    const validEntries = [
      {
        accountType: 'WALLET',
        accountId: 'wallet-1',
        direction: EntryDirection.DEBIT,
        amount: 10000n,
      },
      {
        accountType: 'SALARY_ACCOUNT',
        accountId: 'salary-1',
        direction: EntryDirection.CREDIT,
        amount: 10000n,
      },
    ];

    it('should reject fewer than two entries', async () => {
      await expect(
        service.recordTransaction('user-1', 'REF-001', [validEntries[0]]),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject zero or negative amounts', async () => {
      const entries = [
        ...validEntries,
        {
          accountType: 'WALLET',
          accountId: 'wallet-2',
          direction: EntryDirection.DEBIT,
          amount: 0n,
        },
      ];

      await expect(
        service.recordTransaction('user-1', 'REF-002', entries),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject unbalanced entries', async () => {
      const entries = [
        validEntries[0],
        {
          ...validEntries[1],
          amount: 5000n,
        },
      ];

      await expect(
        service.recordTransaction('user-1', 'REF-003', entries),
      ).rejects.toThrow(BadRequestException);
    });

    it('should record a balanced transaction', async () => {
      const expectedTransaction = {
        id: 'transaction-1',
        userId: 'user-1',
        reference: 'REF-004',
        status: TransactionStatus.PENDING,
        entries: validEntries,
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback) =>
          callback({
            ledgerTransaction: {
              create: jest.fn().mockResolvedValue(expectedTransaction),
            },
          }),
      );

      const result = await service.recordTransaction(
        'user-1',
        'REF-004',
        validEntries,
      );

      expect(result).toEqual(expectedTransaction);
    });
  });

  describe('findAll', () => {
    it('should retrieve transactions belonging to a user', async () => {
      const transactions = [{ id: 'transaction-1' }];

      mockPrisma.ledgerTransaction.findMany.mockResolvedValue(transactions);

      const result = await service.findAll('user-1');

      expect(result).toEqual(transactions);
      expect(mockPrisma.ledgerTransaction.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        include: { entries: true },
        orderBy: { createdAt: 'desc' },
      });
    });
  });
});
