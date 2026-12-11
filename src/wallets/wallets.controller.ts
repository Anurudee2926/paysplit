import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { CreateWalletDto, UpdateWalletDto } from './dto/wallet.dto';
import { WalletsService } from './wallets.service';

@ApiTags('Wallets (savings)')
@ApiBearerAuth()
@Controller('wallets')
export class WalletsController {
  constructor(private readonly walletsService: WalletsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a savings wallet (pocket)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWalletDto) {
    return this.walletsService.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List wallets with their balances (kobo, as strings) and split rule' })
  findAll(@CurrentUser() user: AuthUser) {
    return this.walletsService.findAll(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One wallet with its balance' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.walletsService.findOne(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename a wallet' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWalletDto) {
    return this.walletsService.update(user.id, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an EMPTY wallet (its split rule is removed too)' })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.walletsService.remove(user.id, id);
  }
}
