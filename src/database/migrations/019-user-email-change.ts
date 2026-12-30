export const userEmailChangeSchema = `
CREATE TABLE user_email_change_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  new_email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX user_email_change_pending_user_idx
  ON user_email_change_requests(user_id) WHERE consumed_at IS NULL;
CREATE INDEX user_email_change_expiry_idx
  ON user_email_change_requests(expires_at) WHERE consumed_at IS NULL;
`;
