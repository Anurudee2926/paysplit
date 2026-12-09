import { IsIn, IsNotEmpty, IsOptional, IsString, Length } from 'class-validator';

export class CreateWalletDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 50)
  name: string;

  @IsOptional()
  @IsIn(['NGN'])
  currency?: string;
}
