import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination';
import { SplitFrequency, SplitRunStatus } from '../../generated/prisma/client';

export class RunSplitDto {
  /**
   * Optional amount to split, in kobo (string). Leave out to split everything
   * currently available in the collection account.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{0,17}$/, { message: 'amount must be a positive whole number of kobo.' })
  amount?: string;
}

export class ListSplitRunsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(SplitRunStatus)
  status?: SplitRunStatus;
}

export class UpdateScheduleDto {
  /** MONTHLY (uses dayOfMonth) or WEEKLY (uses dayOfWeek). */
  @IsOptional()
  @IsEnum(SplitFrequency)
  frequency?: SplitFrequency;

  /** 1-31. Days past the end of a month run on its last day. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  dayOfMonth?: number;

  /** 0 = Sunday … 6 = Saturday. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek?: number;

  /** Hour of day in Lagos time (0-23). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  hour?: number;

  /** Split automatically the moment salary lands (default true). */
  @IsOptional()
  @IsBoolean()
  autoSplitOnPayIn?: boolean;

  /** Turn the pay-cycle schedule on or off. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
