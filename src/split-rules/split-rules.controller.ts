import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { CreateSplitRuleDto, PreviewSplitDto, UpdateSplitRuleDto } from './dto/split-rule.dto';
import { SplitRulesService } from './split-rules.service';

@ApiTags('Split rules')
@ApiBearerAuth()
@Controller('split-rules')
export class SplitRulesController {
  constructor(private readonly rules: SplitRulesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a rule: FIXED kobo or PERCENTAGE (basis points) to one wallet or beneficiary' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSplitRuleDto) {
    return this.rules.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List rules in the order they are applied (priority, then age)' })
  findAll(@CurrentUser() user: AuthUser) {
    return this.rules.findAll(user.id);
  }

  /** Dry run only: nothing is moved or recorded. */
  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview how an amount would be split right now (no money moves)' })
  preview(@CurrentUser() user: AuthUser, @Body() dto: PreviewSplitDto) {
    return this.rules.preview(user.id, BigInt(dto.amount));
  }

  @Get(':id')
  @ApiOperation({ summary: 'One rule' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.findOne(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change type, value, priority or turn a rule on/off' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSplitRuleDto) {
    return this.rules.update(user.id, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a rule' })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.remove(user.id, id);
  }
}
