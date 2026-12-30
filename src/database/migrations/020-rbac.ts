export const rbacSchema = `
CREATE TABLE IF NOT EXISTS rbac_roles (
  id TEXT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(240) NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS rbac_roles_name_lower_unique ON rbac_roles (LOWER(name));
CREATE TABLE IF NOT EXISTS rbac_role_permissions (
  role_id TEXT NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL,
  PRIMARY KEY (role_id, permission_id)
);
CREATE TABLE IF NOT EXISTS rbac_audit_log (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action VARCHAR(40) NOT NULL,
  role_id TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS rbac_audit_log_occurred_idx ON rbac_audit_log(occurred_at DESC);
INSERT INTO rbac_roles (id, name, description, is_system) VALUES
  ('admin', 'Administrador', 'Acesso administrativo completo.', TRUE),
  ('user', 'Usuário', 'Perfil sem permissões financeiras concedidas.', TRUE)
ON CONFLICT (id) DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_rbac_role_fkey') THEN
    ALTER TABLE "user" ADD CONSTRAINT user_rbac_role_fkey FOREIGN KEY (role) REFERENCES rbac_roles(id);
  END IF;
END $$;
`;
