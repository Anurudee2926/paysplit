import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class CreateBeneficiaryDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 100)
  accountName: string;

  @IsString()
  @Matches(/^\d{10}$/)
  accountNumber: string;

  @IsString()
  @IsNotEmpty()
  bankCode: string;

  @IsString()
  @IsNotEmpty()
  bankName: string;
}