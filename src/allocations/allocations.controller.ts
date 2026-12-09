import { Body, Controller, Get, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { AllocationsService } from './allocations.service';
import { CreateAllocationDto } from './dto/create-allocation.dto/create-allocation.dto';
import { PreviewSplitDto } from './dto/preview-split.dto';

@Controller('allocations')
export class AllocationsController {
  constructor(private readonly allocationsService: AllocationsService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAllocationDto) {
    return this.allocationsService.create(user.id, dto);
  }

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.allocationsService.findAll(user.id);
  }

  /** Dry run only: nothing is moved or recorded. */
  @Post('preview')
  preview(@CurrentUser() user: AuthUser, @Body() dto: PreviewSplitDto) {
    return this.allocationsService.preview(user.id, BigInt(dto.salary));
  }
}
