import { IsNotEmpty, IsString, Length } from 'class-validator';

export class CreateWalletDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 50)
  name: string;

  @IsString()
  @IsNotEmpty()
  currency: string;
}