import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateBeneficiaryDto {
  /** 10-digit NUBAN account number. */
  @IsString()
  @Matches(/^\d{10}$/, { message: 'accountNumber must be exactly 10 digits.' })
  accountNumber: string;

  /** Bank code from GET /banks, e.g. "058". */
  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'bankCode must be 3-6 digits.' })
  bankCode: string;

  /**
   * Optional. The server looks the real name up at the bank (name enquiry) and
   * uses that. This value is only used if the lookup is unavailable.
   */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 100)
  accountName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 100)
  bankName?: string;

  /** Friendly label, e.g. "Mum". */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  nickname?: string;
}

/**
 * Only the nickname can change. To pay a different bank account, delete the
 * beneficiary and add a new one — so payouts can never be silently redirected.
 */
export class UpdateBeneficiaryDto {
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  nickname: string;
}
