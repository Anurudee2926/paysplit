import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class CreateBeneficiaryDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 100)
  accountName: string;

  @IsString()
  @Matches(/^\d{10}$/, { message: 'accountNumber must be exactly 10 digits.' })
  accountNumber: string;

  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'bankCode must be 3-6 digits.' })
  bankCode: string;

  @IsString()
  @IsNotEmpty()
  @Length(2, 100)
  bankName: string;
}
