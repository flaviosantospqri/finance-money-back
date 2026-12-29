import { Body, Controller, Get, Post } from '@nestjs/common';
import { ReportQueryDto } from './dto/report-query.dto.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('options')
  options() { return this.reports.options(); }

  @Post('query')
  query(@Body() input: ReportQueryDto) { return this.reports.query(input); }
}
