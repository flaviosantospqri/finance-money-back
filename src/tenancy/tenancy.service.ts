import { ForbiddenException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../database/database.service.js';

export type TenantMembership = {
  tenantId: string;
  tenantName: string;
  tenantStatus: 'active' | 'suspended';
  membershipId: string;
  roleId: string;
  roleName: string;
};

@Injectable()
export class TenancyService implements OnModuleInit, OnModuleDestroy {
  private expirySweep: NodeJS.Timeout | undefined;
  constructor(private readonly database: DatabaseService) {}

  onModuleInit() {
    this.expirySweep = setInterval(() => { void this.expireSupportSessions().catch(() => undefined); }, 60_000);
    this.expirySweep.unref();
  }

  onModuleDestroy() {
    if (this.expirySweep) clearInterval(this.expirySweep);
  }

  async listForUser(userId: string): Promise<TenantMembership[]> {
    const { rows } = await this.database.query<TenantMembership>(`
      SELECT t.id AS "tenantId", t.name AS "tenantName", t.status AS "tenantStatus",
             m.id AS "membershipId", m.role_id AS "roleId", r.name AS "roleName"
      FROM tenant_memberships m
      JOIN tenants t ON t.id = m.tenant_id
      JOIN tenant_roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      WHERE m.user_id = $1 AND m.status = 'active'
      ORDER BY t.name, t.id
    `, [userId]);
    return rows;
  }

  async requireMembership(userId: string, tenantId: string): Promise<TenantMembership> {
    const { rows } = await this.database.query<TenantMembership>(`
      SELECT t.id AS "tenantId", t.name AS "tenantName", t.status AS "tenantStatus",
             m.id AS "membershipId", m.role_id AS "roleId", r.name AS "roleName"
      FROM tenant_memberships m
      JOIN tenants t ON t.id = m.tenant_id
      JOIN tenant_roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      WHERE m.user_id = $1 AND m.tenant_id = $2 AND m.status = 'active'
      LIMIT 1
    `, [userId, tenantId]);
    const membership = rows[0];
    if (!membership || membership.tenantStatus !== 'active') {
      await this.recordDenied(userId, tenantId);
      throw new ForbiddenException('Tenant ausente, suspenso ou sem vínculo ativo.');
    }
    return membership;
  }

  async permissionsForMembership(membership: TenantMembership): Promise<string[]> {
    const { rows } = await this.database.query<{ permission_id: string }>(`
      SELECT permission_id FROM tenant_role_permissions
      WHERE tenant_id = $1 AND role_id = $2
    `, [membership.tenantId, membership.roleId]);
    return rows.map((row) => row.permission_id);
  }

  async recordDenied(userId: string, requestedTenantId: string | null): Promise<void> {
    try {
      await this.database.query(`
        INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details)
        SELECT $1, CASE WHEN EXISTS (SELECT 1 FROM tenants WHERE id = $2::uuid) THEN $2::uuid ELSE NULL END,
               'tenant.access_denied', 'denied', jsonb_build_object('requestedTenantId', $2)
      `, [userId, requestedTenantId]);
    } catch { /* Denial remains effective if audit storage is temporarily unavailable. */ }
  }

  async recordContextSelected(userId: string, tenantId: string): Promise<void> {
    try {
      await this.database.query(`
        INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details)
        VALUES ($1, $2, 'tenant.context_selected', 'success', '{}'::jsonb)
      `, [userId, tenantId]);
    } catch { /* Auditing does not grant access; validated access remains available if logging is degraded. */ }
  }

  async validateSupportSession(userId: string, token: string) {
    await this.expireSupportSessions(userId);
    return this.database.query<{ tenant_id: string }>(`
      SELECT tenant_id FROM platform_support_sessions
      WHERE actor_id = $1 AND token_hash = $2
        AND read_only = TRUE AND ended_at IS NULL AND expires_at > NOW()
      LIMIT 1
    `, [userId, createHash('sha256').update(token).digest('hex')]);
  }

  private async expireSupportSessions(userId?: string) {
    const expired = await this.database.query<{ id: string; tenant_id: string; actor_id: string }>(`
      UPDATE platform_support_sessions SET ended_at=expires_at,outcome='expired'
      WHERE ended_at IS NULL AND expires_at <= NOW() AND ($1::text IS NULL OR actor_id=$1) RETURNING id,tenant_id,actor_id
    `, [userId ?? null]);
    for (const session of expired.rows) {
      await this.database.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details)
        VALUES ($1,$2,'platform.support_session_ended','success',$3::jsonb)`, [session.actor_id, session.tenant_id, JSON.stringify({ supportSessionId: session.id, outcome: 'expired' })]);
    }
  }
}
