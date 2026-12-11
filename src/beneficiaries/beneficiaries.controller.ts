import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { BeneficiariesService } from './beneficiaries.service';
import { CreateBeneficiaryDto, UpdateBeneficiaryDto } from './dto/beneficiary.dto';

@ApiTags('Beneficiaries')
@ApiBearerAuth()
@Controller('beneficiaries')
export class BeneficiariesController {
  constructor(private readonly beneficiariesService: BeneficiariesService) {}

  @Post()
  @ApiOperation({
    summary: 'Save a bank account to pay (name is confirmed with the bank)',
    description: '`verified: true` means the account name came from the bank (name enquiry).',
  })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBeneficiaryDto) {
    return this.beneficiariesService.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List beneficiaries with their split rule' })
  findAll(@CurrentUser() user: AuthUser) {
    return this.beneficiariesService.findAll(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One beneficiary, including the total paid to them so far' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.beneficiariesService.findOne(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change the nickname (bank details cannot be edited — add a new beneficiary)' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBeneficiaryDto) {
    return this.beneficiariesService.update(user.id, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a beneficiary (and its split rule); history is kept' })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.beneficiariesService.remove(user.id, id);
  }
}
