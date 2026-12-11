import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class UpdateProfileDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  firstName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  lastName?: string;

  /** Nigerian mobile number, e.g. "08031234567" or "+2348031234567". */
  @IsOptional()
  @Matches(/^(\+234|0)[789][01]\d{8}$/, { message: 'phone must be a Nigerian mobile number.' })
  phone?: string;
}
