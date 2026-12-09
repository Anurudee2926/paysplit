import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { UsersModule } from '../users/users.module';
import { JwtAuthGuard } from './jwt-auth.guard';
import { TokenVerifierService } from './token-verifier.service';

@Module({
  imports: [UsersModule],
  providers: [TokenVerifierService, { provide: APP_GUARD, useClass: JwtAuthGuard }],
  exports: [TokenVerifierService],
})
export class AuthModule {}
