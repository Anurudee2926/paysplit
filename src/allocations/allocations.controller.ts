
import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { AllocationsService } from './allocations.service';
import { CreateAllocationDto } from './dto/create-allocation.dto/create-allocation.dto';

@Controller('allocations')
export class AllocationsController {
  constructor(private readonly allocationsService: AllocationsService) {}

  @Post()
  create(
    @Query('userId') userId: string,
    @Body() createAllocationDto: CreateAllocationDto,
  ) {
    return this.allocationsService.create(userId, createAllocationDto);
  }

  @Get()
  findAll(@Query('userId') userId: string) {
    return this.allocationsService.findAll(userId);
  }
}
