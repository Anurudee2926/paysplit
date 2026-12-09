
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MinLength,
  ValidateNested,
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { EntryDirection } from '../../generated/prisma/client';

class LedgerEntryDto {
  @IsString()
  @IsNotEmpty()
  accountType: string;

  @IsUUID()
  accountId: string;

  @IsEnum(EntryDirection)
  direction: EntryDirection;

  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'Amount must be a positive whole number.',
  })
  amount: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  currency?: string;
}

export class CreateLedgerTransactionDto {
  @IsString()
  @IsNotEmpty()
  reference: string;

  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => LedgerEntryDto)
  entries: LedgerEntryDto[];
}
