import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { CloseFinancialMonthDto, DeleteFinancialMonthDto, ReopenFinancialMonthDto } from './dto/financial-closing.dto.js';
import { FinancialClosingsService } from './financial-closings.service.js';

@Controller('financial-closings')
export class FinancialClosingsController {
  constructor(private readonly closings: FinancialClosingsService) {}

  @Get()
  list(@Query('year') year: string) { return this.closings.list(year); }

  @Get(':period/versions')
  versions(@Param('period') period: string) { return this.closings.versions(period); }

  @Get(':period')
  preview(@Param('period') period: string) { return this.closings.preview(period); }

  @Post(':period/close')
  close(@Param('period') period: string, @Body() body: CloseFinancialMonthDto) {
    return this.closings.close(period, body.responsible);
  }

  @Post(':period/reopen')
  reopen(@Param('period') period: string, @Body() body: ReopenFinancialMonthDto) {
    return this.closings.reopen(period, body.responsible, body.reason);
  }

  @Delete(':period')
  remove(@Param('period') period: string, @Body() body: DeleteFinancialMonthDto) {
    return this.closings.remove(period, body.responsible);
  }
}
