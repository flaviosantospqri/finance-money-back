export const platformBackofficeSchema = `
ALTER TABLE tenants ADD COLUMN legal_name VARCHAR(200);
ALTER TABLE tenants ADD COLUMN cnpj VARCHAR(14);
CREATE UNIQUE INDEX tenants_cnpj_unique ON tenants(cnpj) WHERE cnpj IS NOT NULL;

CREATE TABLE platform_support_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id TEXT NOT NULL REFERENCES "user"(id),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  token_hash CHAR(64) NOT NULL UNIQUE,
  reason VARCHAR(500) NOT NULL,
  read_only BOOLEAN NOT NULL DEFAULT TRUE CHECK (read_only = TRUE),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  outcome VARCHAR(20) NOT NULL DEFAULT 'started' CHECK (outcome IN ('started','ended','expired')),
  CHECK (expires_at > started_at)
);
CREATE INDEX platform_support_sessions_actor_active_idx
  ON platform_support_sessions(actor_id, expires_at DESC) WHERE ended_at IS NULL;
CREATE INDEX platform_support_sessions_expiry_idx
  ON platform_support_sessions(expires_at) WHERE ended_at IS NULL;
`;
