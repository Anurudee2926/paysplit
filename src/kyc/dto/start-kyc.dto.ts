import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { IdentityType } from '../../generated/prisma/client';

export class StartKycDto {
  @ApiProperty({
    enum: IdentityType,
    example: IdentityType.NIN,
  })
  @IsEnum(IdentityType)
  idType!: IdentityType;
}