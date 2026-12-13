import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUrl, Matches } from 'class-validator';
import { IdentityType } from '../../generated/prisma/client';

export class ProvisionCollectionAccountDto {
  /** Must be the same identity type you verified with. */
  @ApiProperty({ enum: IdentityType, example: IdentityType.NIN })
  @IsEnum(IdentityType)
  idType: IdentityType;

  /**
   * The same 11-digit BVN/NIN you verified with. Banks need it to open the
   * dedicated account. It is passed to the provider and NOT stored.
   */
  @ApiProperty({ example: '70123456789' })
  @IsString()
  @Matches(/^\d{11}$/, { message: 'idNumber must be exactly 11 digits.' })
  idNumber: string;
}

export class TestPayInDto {
  /** Amount in kobo (string), between "100" and "1000000000". */
  @IsString()
  @Matches(/^[1-9]\d{2,9}$/, { message: 'amount must be between 100 and 1000000000 kobo.' })
  amount: string;

  /** Where the hosted checkout sends the browser afterwards (optional). */
  @IsOptional()
  @IsUrl({ require_tld: false })
  callbackUrl?: string;
}
