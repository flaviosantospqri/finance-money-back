import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from 'pg';
import { initialCashBookSchema } from './migrations/001-cash-book.js';
import { financialForecastsSchema } from './migrations/002-financial-forecasts.js';
import { investmentsSchema } from './migrations/003-investments.js';
import { accountInstitutionSchema } from './migrations/004-account-institution.js';
import { financialRepassesSchema } from './migrations/005-financial-repasses.js';
import { categoryRepasseSchema } from './migrations/006-category-repasse.js';
import { cashBookEntryOrderSchema } from './migrations/007-cash-book-entry-order.js';
import { categoryHierarchySchema } from './migrations/008-category-hierarchy.js';
import { forecastGroupsSchema } from './migrations/009-forecast-groups.js';
import { investmentLedgerOnlySchema } from './migrations/010-investment-ledger-only.js';
import { globalRepassesSourceSchema } from './migrations/011-global-repasses-source.js';
import { investmentRefundSchema } from './migrations/012-investment-refund.js';
import { forecastIncomePercentageSchema } from './migrations/013-forecast-income-percentage.js';
import { categoryNameScopeSchema } from './migrations/014-category-name-scope.js';
import { forecastIncomePercentageZeroSchema } from './migrations/015-forecast-income-percentage-zero.js';
import { forecastRetentionSchema } from './migrations/016-forecast-retention.js';
import { financialClosingsSchema } from './migrations/017-financial-closings.js';
import { userInvitationsSchema } from './migrations/018-user-invitations.js';
import { userEmailChangeSchema } from './migrations/019-user-email-change.js';
import { rbacSchema } from './migrations/020-rbac.js';
import { allPermissionIds } from '../auth/permissions.catalog.js';
import { tenancyFoundationSchema } from './migrations/021-tenancy-foundation.js';
import { platformBackofficeSchema } from './migrations/022-platform-backoffice.js';
import { billingSignupsSchema } from './migrations/023-billing-signups.js';
import { TenantContext } from '../tenancy/tenant-context.js';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;
  private readonly rlsRuntimeRole = 'fllatech_rls_runtime';
  private useRlsRuntimeRole = false;

  constructor(config: ConfigService) {
    const connectionString = config.get<string>('DATABASE_URL');
    if (!connectionString) throw new Error('DATABASE_URL must be configured.');
    const secureConnectionString = connectionString.replace(
      /([?&])sslmode=require(?=&|$)/,
      '$1sslmode=verify-full',
    );
    this.pool = new Pool({
      connectionString: secureConnectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  async onModuleInit() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'fllatech-money-migrations',
      ]);
      await this.configureRlsRuntimeRole(client);
      await client.query(
        'CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
      );
      const applied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['001-cash-book'],
      );
      if (applied.rowCount === 0) {
        await client.query(initialCashBookSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['001-cash-book'],
        );
        this.logger.log('Applied database migration 001-cash-book.');
      }
      const forecastsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['002-financial-forecasts'],
      );
      if (forecastsApplied.rowCount === 0) {
        await client.query(financialForecastsSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['002-financial-forecasts'],
        );
        this.logger.log('Applied database migration 002-financial-forecasts.');
      }
      const investmentsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['003-investments'],
      );
      if (investmentsApplied.rowCount === 0) {
        await client.query(investmentsSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['003-investments'],
        );
        this.logger.log('Applied database migration 003-investments.');
      }
      const accountInstitutionApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['004-account-institution'],
      );
      if (accountInstitutionApplied.rowCount === 0) {
        await client.query(accountInstitutionSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['004-account-institution'],
        );
        this.logger.log('Applied database migration 004-account-institution.');
      }
      const financialRepassesApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['005-financial-repasses'],
      );
      if (financialRepassesApplied.rowCount === 0) {
        await client.query(financialRepassesSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['005-financial-repasses'],
        );
        this.logger.log('Applied database migration 005-financial-repasses.');
      }
      const categoryRepasseApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['006-category-repasse'],
      );
      if (categoryRepasseApplied.rowCount === 0) {
        await client.query(categoryRepasseSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['006-category-repasse'],
        );
        this.logger.log('Applied database migration 006-category-repasse.');
      }
      const cashBookOrderApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['007-cash-book-entry-order'],
      );
      if (cashBookOrderApplied.rowCount === 0) {
        await client.query(cashBookEntryOrderSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['007-cash-book-entry-order'],
        );
        this.logger.log('Applied database migration 007-cash-book-entry-order.');
      }
      const categoryHierarchyApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['008-category-hierarchy'],
      );
      if (categoryHierarchyApplied.rowCount === 0) {
        await client.query(categoryHierarchySchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['008-category-hierarchy'],
        );
        this.logger.log('Applied database migration 008-category-hierarchy.');
      }
      const forecastGroupsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['009-forecast-groups'],
      );
      if (forecastGroupsApplied.rowCount === 0) {
        await client.query(forecastGroupsSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['009-forecast-groups'],
        );
        this.logger.log('Applied database migration 009-forecast-groups.');
      }
      const investmentLedgerOnlyApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['010-investment-ledger-only'],
      );
      if (investmentLedgerOnlyApplied.rowCount === 0) {
        await client.query(investmentLedgerOnlySchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['010-investment-ledger-only'],
        );
        this.logger.log('Applied database migration 010-investment-ledger-only.');
      }
      const globalRepassesSourceApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['011-global-repasses-source'],
      );
      if (globalRepassesSourceApplied.rowCount === 0) {
        await client.query(globalRepassesSourceSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['011-global-repasses-source'],
        );
        this.logger.log('Applied database migration 011-global-repasses-source.');
      }
      const investmentRefundApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['012-investment-refund'],
      );
      if (investmentRefundApplied.rowCount === 0) {
        await client.query(investmentRefundSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['012-investment-refund'],
        );
        this.logger.log('Applied database migration 012-investment-refund.');
      }
      const forecastIncomePercentageApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['013-forecast-income-percentage'],
      );
      if (forecastIncomePercentageApplied.rowCount === 0) {
        await client.query(forecastIncomePercentageSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['013-forecast-income-percentage'],
        );
        this.logger.log('Applied database migration 013-forecast-income-percentage.');
      }
      const categoryNameScopeApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['014-category-name-scope'],
      );
      if (categoryNameScopeApplied.rowCount === 0) {
        await client.query(categoryNameScopeSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['014-category-name-scope'],
        );
        this.logger.log('Applied database migration 014-category-name-scope.');
      }
      const forecastIncomePercentageZeroApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['015-forecast-income-percentage-zero'],
      );
      if (forecastIncomePercentageZeroApplied.rowCount === 0) {
        await client.query(forecastIncomePercentageZeroSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['015-forecast-income-percentage-zero'],
        );
        this.logger.log('Applied database migration 015-forecast-income-percentage-zero.');
      }
      const forecastRetentionApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['016-forecast-retention'],
      );
      if (forecastRetentionApplied.rowCount === 0) {
        await client.query(forecastRetentionSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['016-forecast-retention'],
        );
        this.logger.log('Applied database migration 016-forecast-retention.');
      }
      const financialClosingsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['017-financial-closings'],
      );
      if (financialClosingsApplied.rowCount === 0) {
        await client.query(financialClosingsSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['017-financial-closings'],
        );
        this.logger.log('Applied database migration 017-financial-closings.');
      }
      const userInvitationsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['018-user-invitations'],
      );
      if (userInvitationsApplied.rowCount === 0) {
        await client.query(userInvitationsSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['018-user-invitations'],
        );
        this.logger.log('Applied database migration 018-user-invitations.');
      }
      const userEmailChangeApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['019-user-email-change'],
      );
      if (userEmailChangeApplied.rowCount === 0) {
        await client.query(userEmailChangeSchema);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          ['019-user-email-change'],
        );
        this.logger.log('Applied database migration 019-user-email-change.');
      }
      const rbacApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1', ['020-rbac'],
      );
      if (rbacApplied.rowCount === 0) {
        await client.query(rbacSchema);
        for (const permissionId of allPermissionIds) {
          await client.query(
            'INSERT INTO rbac_role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            ['admin', permissionId],
          );
        }
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', ['020-rbac']);
        this.logger.log('Applied database migration 020-rbac.');
      }
      const tenancyApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1', ['021-tenancy-foundation'],
      );
      if (tenancyApplied.rowCount === 0) {
        await client.query(tenancyFoundationSchema);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', ['021-tenancy-foundation']);
        this.logger.log('Applied database migration 021-tenancy-foundation.');
      }
      const platformBackofficeApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1', ['022-platform-backoffice'],
      );
      if (platformBackofficeApplied.rowCount === 0) {
        await client.query(platformBackofficeSchema);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', ['022-platform-backoffice']);
        this.logger.log('Applied database migration 022-platform-backoffice.');
      }
      const billingSignupsApplied = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1', ['023-billing-signups'],
      );
      if (billingSignupsApplied.rowCount === 0) {
        await client.query(billingSignupsSchema);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', ['023-billing-signups']);
        this.logger.log('Applied database migration 023-billing-signups.');
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResult<Row>> {
    const tenantId = TenantContext.current();
    return this.withTenantClient(tenantId ?? null, (client) => client.query<Row>(sql, values));
  }

  async transaction<Result>(
    operation: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.setRlsRuntimeRole(client);
      const tenantId = TenantContext.current();
      if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async withTenantClient<Result>(tenantId: string | null, operation: (client: PoolClient) => Promise<Result>): Promise<Result> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.setRlsRuntimeRole(client);
      if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async configureRlsRuntimeRole(client: PoolClient): Promise<void> {
    const { rows } = await client.query<{
      roleName: string;
      bypassesRls: boolean;
      isSuperuser: boolean;
      canCreateRoles: boolean;
    }>(`SELECT current_user AS "roleName", r.rolbypassrls AS "bypassesRls",
        r.rolsuper AS "isSuperuser", r.rolcreaterole AS "canCreateRoles"
      FROM pg_roles r WHERE r.rolname = current_user`);
    const currentRole = rows[0];
    if (!currentRole?.bypassesRls && !currentRole?.isSuperuser) return;
    if (!currentRole.canCreateRoles && !currentRole.isSuperuser) {
      throw new Error('Database role bypasses RLS and cannot provision the restricted runtime role.');
    }

    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${this.rlsRuntimeRole}') THEN
        CREATE ROLE ${this.rlsRuntimeRole} NOLOGIN NOBYPASSRLS;
      ELSE
        ALTER ROLE ${this.rlsRuntimeRole} NOLOGIN NOBYPASSRLS;
      END IF;
    END $$`);
    await client.query(`GRANT ${this.rlsRuntimeRole} TO CURRENT_USER`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${this.rlsRuntimeRole}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${this.rlsRuntimeRole}`);
    await client.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${this.rlsRuntimeRole}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${this.rlsRuntimeRole}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${this.rlsRuntimeRole}`);
    this.useRlsRuntimeRole = true;
    this.logger.warn('Database login bypasses RLS; application queries now run as the restricted FllaTech runtime role.');
  }

  private async setRlsRuntimeRole(client: PoolClient): Promise<void> {
    if (this.useRlsRuntimeRole) await client.query(`SET LOCAL ROLE ${this.rlsRuntimeRole}`);
  }
}
