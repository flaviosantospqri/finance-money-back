export const financialClosingsSchema = `
CREATE TABLE financial_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period CHAR(7) NOT NULL UNIQUE,
  status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  current_version INTEGER NOT NULL DEFAULT 0,
  snapshot JSONB,
  closed_at TIMESTAMPTZ,
  closed_by VARCHAR(120),
  reopened_at TIMESTAMPTZ,
  reopen_reason VARCHAR(1000),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status='open' AND closed_at IS NULL) OR (status='closed' AND closed_at IS NOT NULL AND snapshot IS NOT NULL))
);
CREATE TABLE financial_closing_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES financial_closings(id),
  version INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_by VARCHAR(120) NOT NULL,
  UNIQUE (closing_id,version)
);
CREATE TABLE financial_closing_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES financial_closings(id),
  action VARCHAR(12) NOT NULL CHECK (action IN ('closed','reopened','deleted')),
  actor VARCHAR(120) NOT NULL,
  reason VARCHAR(1000),
  version INTEGER,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX financial_closings_year_idx ON financial_closings(period) WHERE deleted_at IS NULL;
CREATE INDEX financial_closing_audit_closing_idx ON financial_closing_audit(closing_id,occurred_at);
`;
