import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, IsUrl, Length, Matches, MaxLength } from 'class-validator';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** 8-72 characters with at least one letter and one number. */
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;
const PASSWORD_MESSAGE = 'password must be 8-72 characters and contain at least one letter and one number.';

export class SignUpDto {
  /** @example "ada@example.com" */
  @Transform(lower)
  @IsEmail()
  @MaxLength(254)
  email: string;

  /** 8-72 characters, at least one letter and one number. */
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;

  /** @example "Ada" */
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  firstName: string;

  /** @example "Obi" */
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  lastName: string;

  /** Where the confirmation link should send the user (your app URL). */
  @IsOptional()
  @IsUrl({ require_tld: false })
  redirectTo?: string;
}

export class SignInDto {
  @Transform(lower)
  @IsEmail()
  email: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password: string;
}

export class RefreshDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  refreshToken: string;
}

export class SignOutDto {
  /** "local" = this device only (default); "global" = every device. */
  @IsOptional()
  @IsIn(['local', 'global'])
  scope?: 'local' | 'global';
}

export class ForgotPasswordDto {
  @Transform(lower)
  @IsEmail()
  email: string;

  /** Page in your app that the reset link should open. */
  @IsOptional()
  @IsUrl({ require_tld: false })
  redirectTo?: string;
}

export class ResetPasswordDto {
  @Transform(lower)
  @IsEmail()
  email: string;

  /** The 6-digit code from the password-reset email. */
  @IsString()
  @Matches(/^\d{6,10}$/, { message: 'token must be the numeric code from the email.' })
  token: string;

  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;
}

export class ChangePasswordDto {
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;
}
