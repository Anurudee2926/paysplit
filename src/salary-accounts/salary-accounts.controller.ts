import { Body, Controller, Get, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { CreateSalaryAccountDto } from './dto/create-salary-account.dto/create-salary-account.dto';
import { SalaryAccountsService } from './salary-accounts.service';

@Controller('salary-accounts')
export class SalaryAccountsController {
  constructor(private readonly salaryAccountsService: SalaryAccountsService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSalaryAccountDto) {
    return this.salaryAccountsService.create(user.id, dto);
  }

  @Get()
  findOne(@CurrentUser() user: AuthUser) {
    return this.salaryAccountsService.findOne(user.id);
  }
}
