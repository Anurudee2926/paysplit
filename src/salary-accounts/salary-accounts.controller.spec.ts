import { Test, TestingModule } from '@nestjs/testing';
import { SalaryAccountsController } from './salary-accounts.controller';

describe('SalaryAccountsController', () => {
  let controller: SalaryAccountsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SalaryAccountsController],
    }).compile();

    controller = module.get<SalaryAccountsController>(SalaryAccountsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
