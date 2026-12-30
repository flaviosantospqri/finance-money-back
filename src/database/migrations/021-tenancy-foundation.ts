export const tenancyFoundationSchema = `
CREATE TABLE tenants (
  id UUID PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL UNIQUE,
  status VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE tenant_roles (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(240) NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX tenant_roles_name_lower_unique ON tenant_roles(tenant_id, LOWER(name));
CREATE TABLE tenant_role_permissions (
  tenant_id UUID NOT NULL,
  role_id TEXT NOT NULL,
  permission_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES tenant_roles(tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE tenant_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  display_name VARCHAR(100) NOT NULL,
  role_id TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (tenant_id, role_id) REFERENCES tenant_roles(tenant_id, id),
  UNIQUE (tenant_id, user_id),
  CHECK ((status = 'active' AND revoked_at IS NULL) OR (status = 'revoked' AND revoked_at IS NOT NULL))
);
CREATE INDEX tenant_memberships_user_active_idx ON tenant_memberships(user_id, tenant_id) WHERE status = 'active';
CREATE TABLE tenant_audit_log (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT,
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  action VARCHAR(60) NOT NULL,
  outcome VARCHAR(12) NOT NULL CHECK (outcome IN ('success','denied')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX tenant_audit_log_tenant_time_idx ON tenant_audit_log(tenant_id, occurred_at DESC);

INSERT INTO tenants (id, name, slug)
VALUES ('8d7f84a8-88da-4ac5-9707-f6f9e24f5842', 'Fllatech Finance', 'fllatech-finance')
ON CONFLICT (slug) DO NOTHING;
INSERT INTO tenant_roles (tenant_id, id, name, description, is_system)
SELECT id, 'tenant_admin', 'Administrador', 'Administra usuários e dados deste tenant.', TRUE FROM tenants WHERE slug = 'fllatech-finance'
ON CONFLICT (tenant_id, id) DO NOTHING;
INSERT INTO tenant_roles (tenant_id, id, name, description, is_system)
SELECT id, 'tenant_user', 'Usuário', 'Acesso financeiro conforme permissões concedidas.', TRUE FROM tenants WHERE slug = 'fllatech-finance'
ON CONFLICT (tenant_id, id) DO NOTHING;
INSERT INTO tenant_role_permissions (tenant_id, role_id, permission_id)
SELECT t.id, 'tenant_admin', rp.permission_id
FROM tenants t CROSS JOIN rbac_role_permissions rp
WHERE t.slug = 'fllatech-finance' AND rp.role_id = 'admin'
ON CONFLICT DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "user" WHERE LOWER(email) = 'administrativo@fllatech.com.br' AND COALESCE(banned, FALSE) = FALSE) THEN
    RAISE EXCEPTION 'Active bootstrap tenant owner administrativo@fllatech.com.br was not found; tenancy migration stopped before membership bootstrap.';
  END IF;
END $$;
INSERT INTO tenant_memberships (tenant_id, user_id, display_name, role_id, status, revoked_at)
SELECT t.id, u.id, u.name,
       CASE WHEN LOWER(u.email) = 'administrativo@fllatech.com.br' THEN 'tenant_admin' ELSE 'tenant_user' END,
       CASE WHEN COALESCE(u.banned, FALSE) THEN 'revoked' ELSE 'active' END,
       CASE WHEN COALESCE(u.banned, FALSE) THEN NOW() ELSE NULL END
FROM tenants t CROSS JOIN "user" u
WHERE t.slug = 'fllatech-finance'
ON CONFLICT (tenant_id, user_id) DO NOTHING;
INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details)
SELECT u.id, t.id, 'tenant.created', 'success', '{"source":"legacy_bootstrap"}'::jsonb
FROM "user" u CROSS JOIN tenants t
WHERE LOWER(u.email) = 'administrativo@fllatech.com.br' AND t.slug = 'fllatech-finance';
INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details)
SELECT u.id, t.id, 'membership.migrated', 'success', jsonb_build_object('roleId', m.role_id, 'status', m.status)
FROM tenant_memberships m JOIN "user" u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id
WHERE t.slug = 'fllatech-finance';

ALTER TABLE financial_accounts ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_categories ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE cash_book_transfers ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE cash_book_entries ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE cash_book_entry_order ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_forecast_series ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_forecasts ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE forecast_destinations ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE forecast_distributions ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE forecast_reconciliations ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE forecast_groups ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_repasses ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_closings ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE investment_applications ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE investment_transactions ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_closing_versions ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE financial_closing_audit ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE user_invitations ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE user_invitations ADD COLUMN tenant_role_id TEXT;
ALTER TABLE user_invitation_delivery_attempts ADD COLUMN tenant_id UUID REFERENCES tenants(id);
ALTER TABLE user_email_change_requests ADD COLUMN tenant_id UUID REFERENCES tenants(id);

UPDATE financial_accounts SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE financial_categories SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE cash_book_transfers SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE cash_book_entries SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE cash_book_entry_order SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE financial_forecast_series SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE financial_forecasts SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE forecast_destinations SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE forecast_distributions SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE forecast_reconciliations SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE forecast_groups SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE financial_repasses SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE financial_closings SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE investment_applications SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE investment_transactions it SET tenant_id = ia.tenant_id FROM investment_applications ia WHERE ia.id = it.application_id;
UPDATE financial_closing_versions v SET tenant_id = c.tenant_id FROM financial_closings c WHERE c.id = v.closing_id;
UPDATE financial_closing_audit a SET tenant_id = c.tenant_id FROM financial_closings c WHERE c.id = a.closing_id;
UPDATE user_invitations SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE user_invitations i SET tenant_role_id = CASE WHEN i.role = 'admin' THEN 'tenant_admin' ELSE 'tenant_user' END;
UPDATE user_invitation_delivery_attempts SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');
UPDATE user_email_change_requests SET tenant_id = (SELECT id FROM tenants WHERE slug = 'fllatech-finance');

ALTER TABLE financial_accounts ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_categories ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE cash_book_transfers ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE cash_book_entries ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE cash_book_entry_order ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_forecast_series ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_forecasts ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE forecast_destinations ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE forecast_distributions ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE forecast_reconciliations ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE forecast_groups ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_repasses ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_closings ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE investment_applications ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE investment_transactions ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_closing_versions ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE financial_closing_audit ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE user_invitations ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE user_invitation_delivery_attempts ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE user_email_change_requests ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE user_invitations ALTER COLUMN tenant_role_id SET NOT NULL;
ALTER TABLE user_invitations ADD CONSTRAINT user_invitations_tenant_role_fk FOREIGN KEY (tenant_id, tenant_role_id) REFERENCES tenant_roles(tenant_id, id);
ALTER TABLE user_invitations DROP CONSTRAINT IF EXISTS user_invitations_user_id_key;
CREATE UNIQUE INDEX user_invitations_tenant_user_unique ON user_invitations(tenant_id, user_id);

ALTER TABLE financial_accounts ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_categories ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE cash_book_transfers ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE cash_book_entries ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE cash_book_entry_order ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_forecast_series ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_forecasts ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE forecast_destinations ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE forecast_distributions ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE forecast_reconciliations ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE forecast_groups ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_repasses ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_closings ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE investment_applications ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE investment_transactions ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_closing_versions ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE financial_closing_audit ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE user_invitations ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE user_invitation_delivery_attempts ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
ALTER TABLE user_email_change_requests ALTER COLUMN tenant_id SET DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid;

ALTER TABLE financial_accounts DROP CONSTRAINT IF EXISTS financial_accounts_name_key;
CREATE UNIQUE INDEX financial_accounts_tenant_name_unique ON financial_accounts(tenant_id, name);
ALTER TABLE financial_categories DROP CONSTRAINT IF EXISTS financial_categories_name_nature_key;
CREATE UNIQUE INDEX financial_categories_tenant_destination_name_nature_unique ON financial_categories(tenant_id, destination_id, name, nature);
ALTER TABLE forecast_destinations DROP CONSTRAINT IF EXISTS forecast_destinations_name_key;
CREATE UNIQUE INDEX forecast_destinations_tenant_name_unique ON forecast_destinations(tenant_id, name);
ALTER TABLE forecast_groups DROP CONSTRAINT IF EXISTS forecast_groups_name_key;
CREATE UNIQUE INDEX forecast_groups_tenant_name_unique ON forecast_groups(tenant_id, name);
ALTER TABLE financial_closings DROP CONSTRAINT IF EXISTS financial_closings_period_key;
CREATE UNIQUE INDEX financial_closings_tenant_period_unique ON financial_closings(tenant_id, period);

CREATE INDEX financial_accounts_tenant_idx ON financial_accounts(tenant_id);
CREATE INDEX financial_categories_tenant_idx ON financial_categories(tenant_id);
CREATE INDEX cash_book_transfers_tenant_idx ON cash_book_transfers(tenant_id);
CREATE INDEX cash_book_entries_tenant_date_idx ON cash_book_entries(tenant_id, occurred_at) WHERE deleted_at IS NULL;
CREATE INDEX cash_book_entry_order_tenant_idx ON cash_book_entry_order(tenant_id, account_id, period);
CREATE INDEX financial_forecast_series_tenant_idx ON financial_forecast_series(tenant_id);
CREATE INDEX financial_forecasts_tenant_due_idx ON financial_forecasts(tenant_id, due_date) WHERE deleted_at IS NULL;
CREATE INDEX forecast_destinations_tenant_idx ON forecast_destinations(tenant_id);
CREATE INDEX forecast_distributions_tenant_period_idx ON forecast_distributions(tenant_id, period);
CREATE INDEX forecast_reconciliations_tenant_idx ON forecast_reconciliations(tenant_id);
CREATE INDEX forecast_groups_tenant_idx ON forecast_groups(tenant_id);
CREATE INDEX financial_repasses_tenant_idx ON financial_repasses(tenant_id);
CREATE INDEX financial_closings_tenant_period_idx ON financial_closings(tenant_id, period);
CREATE INDEX financial_closing_versions_tenant_idx ON financial_closing_versions(tenant_id, closing_id);
CREATE INDEX financial_closing_audit_tenant_idx ON financial_closing_audit(tenant_id, closing_id);
CREATE INDEX investment_applications_tenant_idx ON investment_applications(tenant_id, account_id);
CREATE INDEX investment_transactions_tenant_idx ON investment_transactions(tenant_id, application_id, occurred_at);

-- Keep relational references inside the same tenant as defense in depth.
CREATE UNIQUE INDEX financial_accounts_id_tenant_unique ON financial_accounts(id, tenant_id);
CREATE UNIQUE INDEX financial_categories_id_tenant_unique ON financial_categories(id, tenant_id);
CREATE UNIQUE INDEX cash_book_transfers_id_tenant_unique ON cash_book_transfers(id, tenant_id);
CREATE UNIQUE INDEX cash_book_entries_id_tenant_unique ON cash_book_entries(id, tenant_id);
CREATE UNIQUE INDEX financial_forecast_series_id_tenant_unique ON financial_forecast_series(id, tenant_id);
CREATE UNIQUE INDEX financial_forecasts_id_tenant_unique ON financial_forecasts(id, tenant_id);
CREATE UNIQUE INDEX forecast_destinations_id_tenant_unique ON forecast_destinations(id, tenant_id);
CREATE UNIQUE INDEX forecast_groups_id_tenant_unique ON forecast_groups(id, tenant_id);
CREATE UNIQUE INDEX financial_closings_id_tenant_unique ON financial_closings(id, tenant_id);
CREATE UNIQUE INDEX investment_applications_id_tenant_unique ON investment_applications(id, tenant_id);
ALTER TABLE cash_book_transfers DROP CONSTRAINT cash_book_transfers_source_account_id_fkey;
ALTER TABLE cash_book_transfers DROP CONSTRAINT cash_book_transfers_destination_account_id_fkey;
ALTER TABLE cash_book_transfers ADD CONSTRAINT cash_book_transfers_source_account_tenant_fk FOREIGN KEY (source_account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE cash_book_transfers ADD CONSTRAINT cash_book_transfers_destination_account_tenant_fk FOREIGN KEY (destination_account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE cash_book_transfers ADD CONSTRAINT cash_book_transfers_source_application_tenant_fk FOREIGN KEY (source_application_id, tenant_id) REFERENCES investment_applications(id, tenant_id);
ALTER TABLE cash_book_transfers ADD CONSTRAINT cash_book_transfers_destination_application_tenant_fk FOREIGN KEY (destination_application_id, tenant_id) REFERENCES investment_applications(id, tenant_id);
ALTER TABLE cash_book_entries DROP CONSTRAINT cash_book_entries_account_id_fkey;
ALTER TABLE cash_book_entries DROP CONSTRAINT cash_book_entries_category_id_fkey;
ALTER TABLE cash_book_entries DROP CONSTRAINT cash_book_entries_transfer_id_fkey;
ALTER TABLE cash_book_entries ADD CONSTRAINT cash_book_entries_account_tenant_fk FOREIGN KEY (account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE cash_book_entries ADD CONSTRAINT cash_book_entries_category_tenant_fk FOREIGN KEY (category_id, tenant_id) REFERENCES financial_categories(id, tenant_id);
ALTER TABLE cash_book_entries ADD CONSTRAINT cash_book_entries_transfer_tenant_fk FOREIGN KEY (transfer_id, tenant_id) REFERENCES cash_book_transfers(id, tenant_id);
ALTER TABLE cash_book_entry_order DROP CONSTRAINT cash_book_entry_order_entry_id_fkey;
ALTER TABLE cash_book_entry_order DROP CONSTRAINT cash_book_entry_order_account_id_fkey;
ALTER TABLE cash_book_entry_order ADD CONSTRAINT cash_book_entry_order_entry_tenant_fk FOREIGN KEY (entry_id, tenant_id) REFERENCES cash_book_entries(id, tenant_id);
ALTER TABLE cash_book_entry_order ADD CONSTRAINT cash_book_entry_order_account_tenant_fk FOREIGN KEY (account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE financial_categories DROP CONSTRAINT IF EXISTS financial_categories_destination_id_fkey;
ALTER TABLE financial_categories DROP CONSTRAINT IF EXISTS financial_categories_parent_category_id_fkey;
ALTER TABLE financial_categories ADD CONSTRAINT financial_categories_destination_tenant_fk FOREIGN KEY (destination_id, tenant_id) REFERENCES forecast_destinations(id, tenant_id);
ALTER TABLE financial_categories ADD CONSTRAINT financial_categories_parent_tenant_fk FOREIGN KEY (parent_category_id, tenant_id) REFERENCES financial_categories(id, tenant_id);
ALTER TABLE financial_forecast_series DROP CONSTRAINT financial_forecast_series_category_id_fkey;
ALTER TABLE financial_forecast_series DROP CONSTRAINT financial_forecast_series_account_id_fkey;
ALTER TABLE financial_forecast_series ADD CONSTRAINT financial_forecast_series_category_tenant_fk FOREIGN KEY (category_id, tenant_id) REFERENCES financial_categories(id, tenant_id);
ALTER TABLE financial_forecast_series ADD CONSTRAINT financial_forecast_series_account_tenant_fk FOREIGN KEY (account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE financial_forecasts DROP CONSTRAINT financial_forecasts_series_id_fkey;
ALTER TABLE financial_forecasts DROP CONSTRAINT financial_forecasts_category_id_fkey;
ALTER TABLE financial_forecasts DROP CONSTRAINT financial_forecasts_account_id_fkey;
ALTER TABLE financial_forecasts DROP CONSTRAINT financial_forecasts_destination_fk;
ALTER TABLE financial_forecasts DROP CONSTRAINT financial_forecasts_group_id_fkey;
ALTER TABLE financial_forecasts ADD CONSTRAINT financial_forecasts_series_tenant_fk FOREIGN KEY (series_id, tenant_id) REFERENCES financial_forecast_series(id, tenant_id);
ALTER TABLE financial_forecasts ADD CONSTRAINT financial_forecasts_category_tenant_fk FOREIGN KEY (category_id, tenant_id) REFERENCES financial_categories(id, tenant_id);
ALTER TABLE financial_forecasts ADD CONSTRAINT financial_forecasts_account_tenant_fk FOREIGN KEY (account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE financial_forecasts ADD CONSTRAINT financial_forecasts_destination_tenant_fk FOREIGN KEY (destination_id, tenant_id) REFERENCES forecast_destinations(id, tenant_id);
ALTER TABLE financial_forecasts ADD CONSTRAINT financial_forecasts_group_tenant_fk FOREIGN KEY (group_id, tenant_id) REFERENCES forecast_groups(id, tenant_id) ON DELETE SET NULL (group_id);
ALTER TABLE forecast_distributions DROP CONSTRAINT forecast_distributions_destination_id_fkey;
ALTER TABLE forecast_distributions ADD CONSTRAINT forecast_distributions_destination_tenant_fk FOREIGN KEY (destination_id, tenant_id) REFERENCES forecast_destinations(id, tenant_id);
ALTER TABLE forecast_reconciliations DROP CONSTRAINT forecast_reconciliations_forecast_id_fkey;
ALTER TABLE forecast_reconciliations DROP CONSTRAINT forecast_reconciliations_cash_book_entry_id_fkey;
ALTER TABLE forecast_reconciliations ADD CONSTRAINT forecast_reconciliations_forecast_tenant_fk FOREIGN KEY (forecast_id, tenant_id) REFERENCES financial_forecasts(id, tenant_id);
ALTER TABLE forecast_reconciliations ADD CONSTRAINT forecast_reconciliations_entry_tenant_fk FOREIGN KEY (cash_book_entry_id, tenant_id) REFERENCES cash_book_entries(id, tenant_id);
ALTER TABLE financial_repasses DROP CONSTRAINT financial_repasses_destination_id_fkey;
ALTER TABLE financial_repasses ADD CONSTRAINT financial_repasses_destination_tenant_fk FOREIGN KEY (destination_id, tenant_id) REFERENCES forecast_destinations(id, tenant_id);
ALTER TABLE financial_closing_versions DROP CONSTRAINT financial_closing_versions_closing_id_fkey;
ALTER TABLE financial_closing_versions ADD CONSTRAINT financial_closing_versions_closing_tenant_fk FOREIGN KEY (closing_id, tenant_id) REFERENCES financial_closings(id, tenant_id);
ALTER TABLE financial_closing_audit DROP CONSTRAINT financial_closing_audit_closing_id_fkey;
ALTER TABLE financial_closing_audit ADD CONSTRAINT financial_closing_audit_closing_tenant_fk FOREIGN KEY (closing_id, tenant_id) REFERENCES financial_closings(id, tenant_id);
ALTER TABLE investment_applications DROP CONSTRAINT investment_applications_account_id_fkey;
ALTER TABLE investment_applications ADD CONSTRAINT investment_applications_account_tenant_fk FOREIGN KEY (account_id, tenant_id) REFERENCES financial_accounts(id, tenant_id);
ALTER TABLE investment_transactions DROP CONSTRAINT investment_transactions_application_id_fkey;
ALTER TABLE investment_transactions DROP CONSTRAINT investment_transactions_transfer_id_fkey;
ALTER TABLE investment_transactions ADD CONSTRAINT investment_transactions_application_tenant_fk FOREIGN KEY (application_id, tenant_id) REFERENCES investment_applications(id, tenant_id);
ALTER TABLE investment_transactions ADD CONSTRAINT investment_transactions_transfer_tenant_fk FOREIGN KEY (transfer_id, tenant_id) REFERENCES cash_book_transfers(id, tenant_id);

DO $$ DECLARE table_name TEXT; BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'financial_accounts','financial_categories','cash_book_transfers','cash_book_entries','cash_book_entry_order',
    'financial_forecast_series','financial_forecasts','forecast_destinations','forecast_distributions',
    'forecast_reconciliations','forecast_groups','financial_repasses','financial_closings',
    'investment_applications','investment_transactions','financial_closing_versions','financial_closing_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', table_name);
  END LOOP;
END $$;
`;
