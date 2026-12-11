import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsString, Matches, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { IdentityType } from '../../generated/prisma/client';

/** Hosted flow (Bytid): the user enters their number on the provider's page. */
export class StartKycDto {
  @ApiProperty({ enum: IdentityType, example: IdentityType.NIN })
  @IsEnum(IdentityType)
  idType!: IdentityType;
}

/** Direct flow (Dojah): BVN or NIN + a selfie for the liveness and face-match checks. */
export class VerifyKycDto {
  @ApiProperty({ enum: IdentityType, example: IdentityType.NIN })
  @IsEnum(IdentityType)
  idType!: IdentityType;

  /** The 11-digit BVN or NIN. Never stored — only a masked copy and a keyed hash are kept. */
  @IsString()
  @Matches(/^\d{11}$/, { message: 'idNumber must be exactly 11 digits.' })
  idNumber!: string;

  /**
   * A clear selfie, Base64-encoded JPEG/PNG (a "data:image/…;base64," prefix is allowed).
   * Max ~3 MB.
   */
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/^data:image\/\w+;base64,/, '').replace(/\s/g, '') : value,
  )
  @IsString()
  @MaxLength(4_000_000)
  @Matches(/^[A-Za-z0-9+/]{100,}={0,2}$/, { message: 'selfieImage must be a Base64-encoded image.' })
  selfieImage!: string;
}
