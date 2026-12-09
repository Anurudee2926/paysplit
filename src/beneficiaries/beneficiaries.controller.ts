
import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { BeneficiariesService } from './beneficiaries.service';
import { CreateBeneficiaryDto } from './dto/create-beneficiary.dto/create-beneficiary.dto';

@Controller('beneficiaries')
export class BeneficiariesController {
  constructor(
    private readonly beneficiariesService: BeneficiariesService,
  ) {}

  @Post()
  create(
    @Query('userId') userId: string,
    @Body() createBeneficiaryDto: CreateBeneficiaryDto,
  ) {
    return this.beneficiariesService.create(userId, createBeneficiaryDto);
  }

  @Get()
  findAll(@Query('userId') userId: string) {
    return this.beneficiariesService.findAll(userId);
  }
}
