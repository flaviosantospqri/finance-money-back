export const billingSignupsSchema = `
CREATE TABLE billing_plans (
  id TEXT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  monthly_amount_cents INTEGER NOT NULL CHECK (monthly_amount_cents > 0),
  annual_discount_percent SMALLINT NOT NULL DEFAULT 20 CHECK (annual_discount_percent BETWEEN 0 AND 80),
  features JSONB NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO billing_plans (id,name,monthly_amount_cents,features) VALUES
 ('essencial','FllaMoney Essencial',3900,'["1 conta conectada","Lançamentos e fechamentos mensais","Emissão de relatórios em PDF"]'),
 ('pro','FllaMoney Pro',7900,'["Até 5 contas conectadas","Fechamentos e comparações financeiras","Exportação PDF, XLSX e CSV"]'),
 ('empresarial','FllaMoney Empresarial',15900,'["Contas ilimitadas","Fechamento em lote","Multiusuários"]');

CREATE TABLE billing_signups (
  id UUID PRIMARY KEY,
  resume_token_hash CHAR(64) NOT NULL,
  plan_id TEXT NOT NULL REFERENCES billing_plans(id),
  billing_cycle VARCHAR(10) NOT NULL CHECK (billing_cycle IN ('monthly','annual')),
  customer_name VARCHAR(160) NOT NULL,
  document_number VARCHAR(14) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email TEXT NOT NULL,
  usage_profile VARCHAR(40) NOT NULL,
  address JSONB NOT NULL,
  user_id TEXT REFERENCES "user"(id),
  tenant_id UUID REFERENCES tenants(id),
  mercadopago_preapproval_id TEXT UNIQUE,
  mercadopago_init_point TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment','pending','active','rejected','cancelled','error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status = 'active' AND tenant_id IS NOT NULL AND user_id IS NOT NULL) OR status <> 'active')
);
CREATE INDEX billing_signups_email_status_idx ON billing_signups (LOWER(email), status, created_at DESC);
CREATE UNIQUE INDEX billing_signups_pending_email_unique ON billing_signups (LOWER(email)) WHERE status IN ('pending_payment','pending');

CREATE TABLE billing_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signup_id UUID NOT NULL UNIQUE REFERENCES billing_signups(id),
  tenant_id UUID UNIQUE REFERENCES tenants(id),
  provider VARCHAR(32) NOT NULL DEFAULT 'mercadopago',
  provider_subscription_id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL REFERENCES billing_plans(id),
  billing_cycle VARCHAR(10) NOT NULL CHECK (billing_cycle IN ('monthly','annual')),
  status VARCHAR(24) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE billing_subscription_events (
  event_key TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  signup_id UUID REFERENCES billing_signups(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  outcome VARCHAR(24) NOT NULL DEFAULT 'received' CHECK (outcome IN ('received','processed','ignored','failed'))
);
CREATE TABLE billing_payments (
  id BIGSERIAL PRIMARY KEY,
  signup_id UUID NOT NULL REFERENCES billing_signups(id),
  provider_payment_id TEXT NOT NULL UNIQUE,
  provider_status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'BRL',
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX billing_payments_signup_idx ON billing_payments(signup_id, occurred_at DESC);
`;
