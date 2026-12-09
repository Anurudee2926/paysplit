
import { Test, TestingModule } from '@nestjs/testing';
import { AllocationsService } from './allocations.service';
import { PrismaService } from '../prisma/prisma.service';
import { AllocationType } from '../generated/prisma/client';

describe('AllocationsService', () => {
  let service: AllocationsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AllocationsService,
        {
          provide: PrismaService,
          useValue: {},
        },
      ],
    }).compile();

    service = module.get<AllocationsService>(AllocationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should calculate fixed allocation', () => {
    const rules = [
      {
        id: '1',
        type: AllocationType.FIXED,
        value: 100000n,
        priority: 1,
      },
    ];

    const result = service.calculateAllocations(600000n, rules);

    expect(result.allocations[0].amount).toBe(100000n);
    expect(result.unallocatedAmount).toBe(500000n);
  });

  it('should calculate percentage allocation', () => {
    const rules = [
      {
        id: '1',
        type: AllocationType.PERCENTAGE,
        value: 1000n,
        priority: 1,
      },
    ];

    const result = service.calculateAllocations(600000n, rules);

    expect(result.allocations[0].amount).toBe(60000n);
    expect(result.unallocatedAmount).toBe(540000n);
  });

  it('should respect allocation priority', () => {
    const rules = [
      {
        id: '2',
        type: AllocationType.FIXED,
        value: 100000n,
        priority: 2,
      },
      {
        id: '1',
        type: AllocationType.FIXED,
        value: 50000n,
        priority: 1,
      },
    ];

    const result = service.calculateAllocations(600000n, rules);

    expect(result.allocations[0].ruleId).toBe('1');
    expect(result.allocations[1].ruleId).toBe('2');
  });

  it('should reject allocations exceeding available salary', () => {
    const rules = [
      {
        id: '1',
        type: AllocationType.FIXED,
        value: 700000n,
        priority: 1,
      },
    ];

    expect(() =>
      service.calculateAllocations(600000n, rules),
    ).toThrow('Insufficient salary');
  });

  it('should reject zero salary', () => {
    expect(() =>
      service.calculateAllocations(0n, []),
    ).toThrow('Salary must be greater than zero.');
  });

  it('should calculate mixed fixed and percentage allocations', () => {
    const rules = [
      {
        id: '1',
        type: AllocationType.PERCENTAGE,
        value: 1000n,
        priority: 1,
      },
      {
        id: '2',
        type: AllocationType.FIXED,
        value: 100000n,
        priority: 2,
      },
      {
        id: '3',
        type: AllocationType.FIXED,
        value: 50000n,
        priority: 3,
      },
      {
        id: '4',
        type: AllocationType.FIXED,
        value: 200000n,
        priority: 4,
      },
    ];

    const result = service.calculateAllocations(600000n, rules);

    expect(result.allocations.map((item) => item.amount)).toEqual([
      60000n,
      100000n,
      50000n,
      200000n,
    ]);

    expect(result.unallocatedAmount).toBe(190000n);
  });
});
