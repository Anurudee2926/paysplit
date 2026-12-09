import { IsString, Matches } from 'class-validator';

export class PreviewSplitDto {
  /** Salary in kobo, as a string (e.g. "60000000" for NGN 600,000). */
  @IsString()
  @Matches(/^[1-9]\d{0,17}$/, { message: 'salary must be a positive whole number of kobo.' })
  salary: string;
}
