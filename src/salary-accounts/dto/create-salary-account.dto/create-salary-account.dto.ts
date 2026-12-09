
import { IsNotEmpty, IsString, Matches } from 'class-validator';

export class CreateSalaryAccountDto {
  @IsString()
  @Matches(/^\d{10}$/, {
    message: 'Virtual account number must contain exactly 10 digits.',
  })
  virtualAccountNumber: string;

  @IsString()
  @IsNotEmpty()
  bankName: string;

  @IsString()
  @IsNotEmpty()
  providerAccountId: string;
}
