import { Test, TestingModule } from '@nestjs/testing';
import { SalaryAccountsService } from './salary-accounts.service';

describe('SalaryAccountsService', () => {
  let service: SalaryAccountsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SalaryAccountsService],
    }).compile();

    service = module.get<SalaryAccountsService>(SalaryAccountsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
