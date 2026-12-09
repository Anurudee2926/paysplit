import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { AllocationType } from '../../../generated/prisma/client';

export class CreateAllocationDto {
  /** Exactly one of walletId / beneficiaryId must be set. */
  @IsOptional()
  @IsUUID()
  walletId?: string;

  @IsOptional()
  @IsUUID()
  beneficiaryId?: string;

  @IsEnum(AllocationType)
  type: AllocationType;

  /** FIXED: amount in kobo. PERCENTAGE: basis points (1000 = 10%, max 10000). */
  @IsString()
  @Matches(/^[1-9]\d{0,17}$/, { message: 'value must be a positive whole number.' })
  value: string;

  /** 1 = highest priority, 10 = lowest. */
  @IsInt()
  @Min(1)
  @Max(10)
  priority: number;
}
