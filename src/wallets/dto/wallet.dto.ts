import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateWalletDto {
  /** A savings pocket name, e.g. "Rent" or "Emergency fund". */
  @Transform(trim)
  @IsString()
  @Length(2, 50)
  name: string;

  /** Only NGN is supported today. */
  @IsOptional()
  @IsIn(['NGN'])
  currency?: string;
}

export class UpdateWalletDto {
  @Transform(trim)
  @IsString()
  @Length(2, 50)
  name: string;
}
