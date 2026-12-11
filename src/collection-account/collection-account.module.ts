import { Module } from '@nestjs/common';
import { SplitsModule } from '../splits/splits.module';
import { CollectionAccountController } from './collection-account.controller';
import { CollectionAccountService } from './collection-account.service';
import { PayInsService } from './payins.service';

@Module({
  imports: [SplitsModule],
  controllers: [CollectionAccountController],
  providers: [CollectionAccountService, PayInsService],
  exports: [PayInsService],
})
export class CollectionAccountModule {}
