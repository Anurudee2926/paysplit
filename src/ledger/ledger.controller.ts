import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { LedgerService } from './ledger.service';

/** Read-only for clients. Money movements are recorded by the engine, not by API callers. */
@Controller('ledger')
export class LedgerController {
  constructor(private readonly ledgerService: LedgerService) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.ledgerService.findAll(user.id);
  }
}
