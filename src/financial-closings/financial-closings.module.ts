import { Module } from '@nestjs/common';
import { FinancialClosingsController } from './financial-closings.controller.js';
import { FinancialClosingsService } from './financial-closings.service.js';

@Module({ controllers: [FinancialClosingsController], providers: [FinancialClosingsService] })
export class FinancialClosingsModule {}
