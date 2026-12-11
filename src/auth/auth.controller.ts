import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuditAction, AuditService } from '../audit/audit.service';
import { maskEmail } from '../common/pii';
import { CurrentUser } from './current-user.decorator';
import type { AuthUser } from './current-user.decorator';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  RefreshDto,
  ResetPasswordDto,
  SignInDto,
  SignOutDto,
  SignUpDto,
} from './dto/auth.dto';
import { Public } from './public.decorator';
import { SupabaseAuthClient } from './supabase-auth.client';

/** Stricter rate limit for credential endpoints (per IP): 10 requests / minute. */
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly supabase: SupabaseAuthClient,
    private readonly audit: AuditService,
  ) {}

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('signup')
  @ApiOperation({
    summary: 'Create an account',
    description:
      'If email confirmation is enabled in Supabase, `session` is null and the user must click the link in the email before signing in.',
  })
  async signUp(@Body() dto: SignUpDto) {
    const result = await this.supabase.signUp(dto);
    await this.audit.record({
      userId: null,
      action: AuditAction.AUTH_SIGNUP,
      entityType: 'auth_user',
      entityId: result.user?.id,
      metadata: { email: maskEmail(dto.email) },
    });
    return {
      user: result.user,
      session: result.session,
      message: result.session ? 'Account created.' : 'Account created. Check your email to confirm it, then sign in.',
    };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('signin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password; returns access and refresh tokens' })
  async signIn(@Body() dto: SignInDto) {
    try {
      const session = await this.supabase.signIn(dto.email, dto.password);
      await this.audit.record({
        userId: null,
        action: AuditAction.AUTH_SIGNIN_SUCCEEDED,
        entityType: 'auth_user',
        entityId: session.user.id,
      });
      return session;
    } catch (err) {
      await this.audit.record({
        userId: null,
        action: AuditAction.AUTH_SIGNIN_FAILED,
        metadata: { email: maskEmail(dto.email) },
      });
      throw err;
    }
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Exchange a refresh token for a new access token (keeps the session alive)' })
  refresh(@Body() dto: RefreshDto) {
    return this.supabase.refresh(dto.refreshToken);
  }

  @ApiBearerAuth()
  @Post('signout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out (revokes the refresh token for this device, or all devices)' })
  async signOut(
    @CurrentUser() user: AuthUser,
    @Headers('authorization') authorization: string,
    @Body() dto: SignOutDto,
  ) {
    await this.supabase.signOut(authorization.slice(7).trim(), dto.scope ?? 'local');
    await this.audit.record({
      userId: user.id,
      action: AuditAction.AUTH_SIGNOUT,
      metadata: { scope: dto.scope ?? 'local' },
    });
    return { signedOut: true };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/forgot')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a password-reset email',
    description: 'Always returns the same message, so it cannot be used to discover which emails have accounts.',
  })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    try {
      await this.supabase.requestPasswordReset(dto.email, dto.redirectTo);
    } catch {
      // Swallow provider errors on purpose (no account enumeration).
    }
    await this.audit.record({
      userId: null,
      action: AuditAction.AUTH_PASSWORD_RESET_REQUESTED,
      metadata: { email: maskEmail(dto.email) },
    });
    return { message: 'If an account exists for that email, a reset code has been sent.' };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password using the code from the reset email' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    const session = await this.supabase.verifyRecoveryCode(dto.email, dto.token);
    await this.supabase.updatePassword(session.accessToken, dto.newPassword);
    await this.audit.record({
      userId: null,
      action: AuditAction.AUTH_PASSWORD_RESET_COMPLETED,
      entityType: 'auth_user',
      entityId: session.user.id,
    });
    return { message: 'Password updated. You are signed in.', session };
  }

  @ApiBearerAuth()
  @Throttle(AUTH_THROTTLE)
  @Post('password/change')
  @HttpCode(200)
  @ApiOperation({ summary: 'Change the password of the signed-in user' })
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Headers('authorization') authorization: string,
    @Body() dto: ChangePasswordDto,
  ) {
    await this.supabase.updatePassword(authorization.slice(7).trim(), dto.newPassword);
    await this.audit.record({ userId: user.id, action: AuditAction.AUTH_PASSWORD_CHANGED });
    return { message: 'Password updated.' };
  }
}
