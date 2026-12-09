

import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
} from 'class-validator';
import { AllocationType } from '../../../generated/prisma/client';

export class CreateAllocationDto {
  @IsOptional()
  @IsUUID()
  walletId?: string;

  @IsOptional()
  @IsUUID()
  beneficiaryId?: string;

  @IsEnum(AllocationType)
  type: AllocationType;

  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'Value must be a positive whole number.',
  })
  value: string;

  @IsInt()
  @Min(1)
  priority: number;
}
