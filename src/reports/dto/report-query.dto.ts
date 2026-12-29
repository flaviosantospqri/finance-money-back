import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class ReportQueryDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate!: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  accountIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  categoryIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  subcategoryIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsIn(['complete', 'income', 'expense', 'movement', 'balance'])
  reportType!: 'complete' | 'income' | 'expense' | 'movement' | 'balance';

  @IsOptional()
  @IsIn(['all', 'income', 'expense'])
  movementDirection?: 'all' | 'income' | 'expense';
}
