
import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { SalaryAccountsService } from './salary-accounts.service';
import { CreateSalaryAccountDto } from './dto/create-salary-account.dto/create-salary-account.dto';

@Controller('salary-accounts')
export class SalaryAccountsController {
  constructor(
    private readonly salaryAccountsService: SalaryAccountsService,
  ) {}

  @Post()
  create(
    @Query('userId') userId: string,
    @Body() createSalaryAccountDto: CreateSalaryAccountDto,
  ) {
    return this.salaryAccountsService.create(userId, createSalaryAccountDto);
  }

  @Get()
  findOne(@Query('userId') userId: string) {
    return this.salaryAccountsService.findOne(userId);
  }
}
