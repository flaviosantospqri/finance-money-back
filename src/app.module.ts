import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { CashBookModule } from './cash-book/cash-book.module.js';
import { DatabaseModule } from './database/database.module.js';
import { FinancialAccountsModule } from './financial-accounts/financial-accounts.module.js';
import { FinancialCategoriesModule } from './financial-categories/financial-categories.module.js';
import { TransfersModule } from './transfers/transfers.module.js';
import { FinancialForecastsModule } from './financial-forecasts/financial-forecasts.module.js';
import { InvestmentsModule } from './investments/investments.module.js';
import { InvestmentEvolutionModule } from './investment-evolution/investment-evolution.module.js';
import { FinancialClosingsModule } from './financial-closings/financial-closings.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { FinancialAccessGuard } from './auth/financial-access.guard.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { ZohoMailService } from './notifications/zoho-mail.service.js';
import { UsersController } from './users/users.controller.js';
import { PermissionsService } from './auth/permissions.service.js';
import { RbacController } from './rbac/rbac.controller.js';
import { AccessController } from './rbac/access.controller.js';
import { TenancyService } from './tenancy/tenancy.service.js';
import { TenantsController } from './tenancy/tenants.controller.js';
import { PlatformTenantsController } from './tenancy/platform-tenants.controller.js';
import { BillingModule } from './billing/billing.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    CashBookModule,
    FinancialAccountsModule,
    FinancialCategoriesModule,
    TransfersModule,
    FinancialForecastsModule,
    InvestmentsModule,
    InvestmentEvolutionModule,
    FinancialClosingsModule,
    ReportsModule,
    BillingModule,
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com
    ObserveModule.forRoot({
      appKey: 'YOUR_APP_KEY',
      appSecret: 'YOUR_APP_SECRET',
      serviceId: 'fllatech-money-api',
    }),
  ],
  controllers: [AppController, NotificationsController, UsersController, RbacController, AccessController, TenantsController, PlatformTenantsController],
  providers: [AppService, ZohoMailService, PermissionsService, TenancyService, { provide: APP_GUARD, useClass: FinancialAccessGuard }],
})
export class AppModule {}
