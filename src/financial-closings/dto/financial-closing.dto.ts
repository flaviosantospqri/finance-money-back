import { IsString, MaxLength, Matches } from 'class-validator';

export class CloseFinancialMonthDto {
  @IsString() @MaxLength(120) responsible!: string;
}

export class ReopenFinancialMonthDto {
  @IsString() @MaxLength(120) responsible!: string;
  @IsString() @MaxLength(1000) reason!: string;
}

export class DeleteFinancialMonthDto {
  @IsString() @MaxLength(120) responsible!: string;
}

export class FinancialClosingPeriodDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) period!: string;
}
