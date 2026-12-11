import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { AllocationType } from '../../generated/prisma/client';

const POSITIVE_INT = /^[1-9]\d{0,17}$/;

export class CreateSplitRuleDto {
  /** Send to this savings wallet… (exactly one of walletId / beneficiaryId) */
  @IsOptional()
  @IsUUID()
  walletId?: string;

  /** …or to this beneficiary. */
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string;

  /** FIXED = an amount in kobo; PERCENTAGE = basis points of the amount being split. */
  @IsEnum(AllocationType)
  type: AllocationType;

  /** FIXED: kobo as a string ("10000000" = ₦100,000). PERCENTAGE: basis points ("1000" = 10%, max "10000"). */
  @IsString()
  @Matches(POSITIVE_INT, { message: 'value must be a positive whole number.' })
  value: string;

  /** 1 = paid first, 10 = paid last. */
  @IsInt()
  @Min(1)
  @Max(10)
  priority: number;
}

/** Change how much or when a rule pays. The destination cannot change (delete and recreate instead). */
export class UpdateSplitRuleDto {
  @IsOptional()
  @IsEnum(AllocationType)
  type?: AllocationType;

  @IsOptional()
  @IsString()
  @Matches(POSITIVE_INT, { message: 'value must be a positive whole number.' })
  value?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  priority?: number;

  /** false = keep the rule but skip it when splitting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PreviewSplitDto {
  /** Amount to split, in kobo as a string (e.g. "60000000" for ₦600,000). */
  @IsString()
  @Matches(POSITIVE_INT, { message: 'amount must be a positive whole number of kobo.' })
  amount: string;
}
