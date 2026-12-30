export const userInvitationsSchema = `
CREATE TABLE user_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'delivery_failed', 'revoked')),
  token_hash TEXT,
  created_by TEXT NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX user_invitations_token_hash_idx
  ON user_invitations(token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX user_invitations_status_expiry_idx
  ON user_invitations(status, expires_at);
CREATE INDEX user_invitations_creator_idx
  ON user_invitations(created_by, created_at);
CREATE TABLE user_invitation_delivery_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id TEXT NOT NULL REFERENCES "user"(id),
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX user_invitation_delivery_actor_idx
  ON user_invitation_delivery_attempts(actor_id, attempted_at);
`;
