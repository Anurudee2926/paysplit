import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { JwtAuthGuard } from './jwt-auth.guard';
import { SupabaseAuthClient } from './supabase-auth.client';
import { TokenVerifierService } from './token-verifier.service';

@Module({
  imports: [UsersModule],
  controllers: [AuthController],
  providers: [
    TokenVerifierService,
    SupabaseAuthClient,
    // Every route requires a valid token unless it is marked @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
  exports: [TokenVerifierService],
})
export class AuthModule {}
