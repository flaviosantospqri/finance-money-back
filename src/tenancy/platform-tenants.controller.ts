import { BadRequestException, ConflictException, Controller, Get, Param, Patch, Post, Body, Req, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { DatabaseService } from '../database/database.service.js';
import { TenancyService } from './tenancy.service.js';
import { auth } from '../auth/auth.js';
import { platformRoleHasPermission, platformTenantsManagePermission } from '../auth/platform-permissions.js';

type PlatformRequest = Request & { authUser?: { id: string; name?: string; email?: string; role?: string }; supportTenantId?: string };
type ProvisionTenantInput = { name?: string; legalName?: string; cnpj?: string; ownerName?: string; ownerEmail?: string };
const provisionUser = (input: { body: { email: string; name: string; role: string; data: Record<string, unknown> } }) => (auth.api as unknown as {
  createUser(input: { body: { email: string; name: string; role: string; data: Record<string, unknown> } }): Promise<{ user: { id: string } }>;
}).createUser(input);

@Controller('platform')
export class PlatformTenantsController {
  constructor(private readonly database: DatabaseService, private readonly tenancy: TenancyService) {}

  @Get('access/me')
  platformAccess(@Req() request: PlatformRequest) {
    if (request.authUser?.role !== 'admin') throw new ForbiddenException('Acesso exclusivo a operadores da plataforma Fllatech.');
    return { id: request.authUser.id, name: request.authUser.name, email: request.authUser.email, permission: platformTenantsManagePermission };
  }

  @Get('tenants')
  async list(@Req() request: PlatformRequest) {
    this.assertOperator(request);
    const { rows } = await this.database.query<{
      id: string; name: string; legalName: string | null; cnpj: string | null; status: 'active' | 'suspended'; createdAt: Date; users: string;
      invitationStatus: string | null;
    }>(`
      SELECT t.id, t.name, t.legal_name AS "legalName", t.cnpj, t.status, t.created_at AS "createdAt",
        COUNT(DISTINCT m.id) FILTER (WHERE m.status = 'active')::text AS users,
        MAX(i.status) FILTER (WHERE i.tenant_role_id = 'tenant_admin' AND i.status IN ('pending','delivery_failed')) AS "invitationStatus"
      FROM tenants t LEFT JOIN tenant_memberships m ON m.tenant_id = t.id
      LEFT JOIN user_invitations i ON i.tenant_id=t.id
      GROUP BY t.id ORDER BY t.created_at DESC, t.id
    `);
    const items = rows.map(row => ({ ...row, users: Number(row.users) }));
    return {
      items,
      summary: {
        total: items.length,
        active: items.filter(item => item.status === 'active').length,
        trial: 0,
        suspended: items.filter(item => item.status === 'suspended').length,
      },
      capabilities: { plans: false, trialStatus: false, mrr: false },
    };
  }

  @Post('tenants')
  async provision(@Body() input: ProvisionTenantInput, @Req() request: PlatformRequest) {
    this.assertOperator(request);
    const name = input.name?.trim() ?? '';
    const legalName = input.legalName?.trim() || null;
    const cnpj = input.cnpj?.replace(/\D/g, '') || null;
    const ownerName = input.ownerName?.trim() ?? '';
    const ownerEmail = input.ownerEmail?.trim().toLowerCase() ?? '';
    if (name.length < 2 || name.length > 160) throw new BadRequestException('Informe um nome de tenant com 2 a 160 caracteres.');
    if (cnpj && cnpj.length !== 14) throw new BadRequestException('Informe um CNPJ válido com 14 dígitos.');
    if (ownerName.length < 2 || ownerName.length > 100) throw new BadRequestException('Informe o nome do primeiro administrador.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) throw new BadRequestException('Informe um e-mail válido para o primeiro administrador.');
    const existingOwner = await this.database.query('SELECT id FROM "user" WHERE LOWER(email)=$1 LIMIT 1', [ownerEmail]);
    if (existingOwner.rowCount) throw new ConflictException('Este e-mail já possui uma identidade no Fllatech. Use o fluxo de convite de usuário após provisionar o tenant.');
    let ownerId: string;
    try {
      const created = await provisionUser({ body: { email: ownerEmail, name: ownerName, role: 'user', data: { banned: true, banReason: 'Convite de tenant pendente' } } });
      ownerId = created.user.id;
    } catch {
      throw new ConflictException('Não foi possível criar a identidade do primeiro administrador.');
    }
    const invitationToken = randomBytes(32).toString('hex');
    const invitationHash = createHash('sha256').update(invitationToken).digest('hex');
    const invitationExpiry = new Date(Date.now() + 60 * 60 * 1000);
    const id = randomUUID();
    const slugBase = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 74) || 'tenant';
    try {
      await this.database.transaction(async client => {
        await client.query('INSERT INTO tenants (id, name, legal_name, cnpj, slug) VALUES ($1,$2,$3,$4,$5)', [id, name, legalName, cnpj, `${slugBase}-${id.slice(0, 8)}`]);
        await client.query(`INSERT INTO tenant_roles (tenant_id,id,name,description,is_system) VALUES
          ($1,'tenant_admin','Administrador','Administra usuários e dados deste tenant.',TRUE),
          ($1,'tenant_user','Usuário','Acesso financeiro conforme permissões concedidas.',TRUE)`, [id]);
        await client.query(`INSERT INTO tenant_role_permissions (tenant_id,role_id,permission_id)
          SELECT $1, CASE role_id WHEN 'admin' THEN 'tenant_admin' ELSE 'tenant_user' END, permission_id
          FROM rbac_role_permissions WHERE role_id IN ('admin','user')`, [id]);
        await client.query(`INSERT INTO user_invitations (tenant_id,tenant_role_id,user_id,email,role,status,token_hash,created_by,expires_at)
          VALUES ($1,'tenant_admin',$2,$3,'admin','pending',$4,$5,$6)`, [id, ownerId, ownerEmail, invitationHash, request.authUser!.id, invitationExpiry]);
        await client.query(`INSERT INTO tenant_memberships (tenant_id,user_id,display_name,role_id,status,revoked_at)
          VALUES ($1,$2,$3,'tenant_admin','revoked',NOW())`, [id, ownerId, ownerName]);
        await client.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details)
          VALUES ($1,$2,'platform.tenant_provisioned','success',$3::jsonb)`, [request.authUser!.id, id, JSON.stringify({ source: 'platform_backoffice', name, legalName, cnpj })]);
      });
    } catch (error) {
      if (cnpj) {
        const duplicate = await this.database.query('SELECT id FROM tenants WHERE cnpj = $1 LIMIT 1', [cnpj]);
        if (duplicate.rowCount) throw new ConflictException('Já existe um tenant cadastrado com este CNPJ.');
      }
      try { await this.database.query('UPDATE "user" SET banned=TRUE,"banReason"=$2,"updatedAt"=NOW() WHERE id=$1', [ownerId, 'Convite de tenant pendente']); } catch { /* Pending identity remains blocked from login. */ }
      throw error;
    }
    try {
      const origin = process.env.FRONTEND_ORIGIN?.split(',')[0]?.trim() || new URL(request.get('origin') || request.get('referer') || 'http://localhost').origin;
      const redirectTo = new URL('/accept-invitation', origin);
      redirectTo.searchParams.set('invitation', invitationToken);
      const emailResult = await auth.api.requestPasswordReset({ headers: fromNodeHeaders(request.headers), body: { email: ownerEmail, redirectTo: redirectTo.toString() } });
      if (!emailResult.status) throw new Error('delivery_failed');
      return { id, name, legalName, cnpj, status: 'active', provisioning: 'created_invitation_sent' };
    } catch {
      await this.database.query(`UPDATE user_invitations SET status='delivery_failed',token_hash=NULL,updated_at=NOW() WHERE tenant_id=$1 AND user_id=$2`, [id, ownerId]);
      return { id, name, legalName, cnpj, status: 'active', provisioning: 'created_invitation_delivery_failed', message: 'Tenant criado, mas o serviço de e-mail não confirmou o convite. Reenvie o convite antes do primeiro acesso.' };
    }
  }

  @Patch('tenants/:tenantId/status')
  async changeStatus(@Param('tenantId') tenantId: string, @Body() body: { status?: string; reason?: string }, @Req() request: PlatformRequest) {
    this.assertOperator(request);
    if (!['active', 'suspended'].includes(body.status ?? '')) throw new BadRequestException('Status deve ser active ou suspended.');
    const reason = body.reason?.trim() ?? '';
    if (reason.length < 4) throw new BadRequestException('Informe a justificativa da alteração.');
    const result = await this.database.transaction(async client => {
      const current = await client.query<{ id: string; name: string; status: string }>('SELECT id,name,status FROM tenants WHERE id = $1 FOR UPDATE', [tenantId]);
      const tenant = current.rows[0];
      if (!tenant) throw new BadRequestException('Tenant não encontrado.');
      const updated = await client.query<{ id: string; name: string; status: string }>(`UPDATE tenants SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id,name,status`, [tenantId, body.status]);
      await client.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details) VALUES ($1,$2,'platform.tenant_status_changed','success',$3::jsonb)`, [request.authUser!.id, tenantId, JSON.stringify({ from: tenant.status, to: body.status, reason })]);
      return updated.rows[0];
    });
    return result;
  }

  @Post('tenants/:tenantId/resend-owner-invitation')
  async resendOwnerInvitation(@Param('tenantId') tenantId: string, @Req() request: PlatformRequest) {
    this.assertOperator(request);
    const { rows } = await this.database.query<{ user_id: string; email: string; status: string; expires_at: Date }>(`
      SELECT user_id,email,status,expires_at FROM user_invitations
      WHERE tenant_id=$1 AND tenant_role_id='tenant_admin' ORDER BY created_at DESC LIMIT 1
    `, [tenantId]);
    const invitation = rows[0];
    if (!invitation || invitation.status === 'accepted' || invitation.status === 'revoked') throw new BadRequestException('Não há convite pendente para o administrador deste tenant.');
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.database.query(`UPDATE user_invitations SET status='pending',token_hash=$3,expires_at=$4,last_sent_at=NOW(),updated_at=NOW() WHERE tenant_id=$1 AND user_id=$2`, [tenantId, invitation.user_id, tokenHash, expiresAt]);
    const origin = process.env.FRONTEND_ORIGIN?.split(',')[0]?.trim() || new URL(request.get('origin') || request.get('referer') || 'http://localhost').origin;
    const redirectTo = new URL('/accept-invitation', origin);
    redirectTo.searchParams.set('invitation', token);
    try {
      const result = await auth.api.requestPasswordReset({ headers: fromNodeHeaders(request.headers), body: { email: invitation.email, redirectTo: redirectTo.toString() } });
      if (!result.status) throw new Error('delivery_failed');
    } catch {
      await this.database.query(`UPDATE user_invitations SET status='delivery_failed',token_hash=NULL,updated_at=NOW() WHERE tenant_id=$1 AND user_id=$2 AND token_hash=$3`, [tenantId, invitation.user_id, tokenHash]);
      throw new ConflictException('O convite não foi confirmado pelo serviço de e-mail. Tente novamente.');
    }
    await this.database.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details) VALUES ($1,$2,'platform.tenant_owner_invitation_resent','success','{}'::jsonb)`, [request.authUser!.id, tenantId]);
    return { sent: true };
  }

  @Post('tenants/:tenantId/support-sessions')
  async startSupport(@Param('tenantId') tenantId: string, @Body() body: { reason?: string }, @Req() request: PlatformRequest) {
    this.assertOperator(request);
    const reason = body.reason?.trim() ?? '';
    if (reason.length < 8 || reason.length > 500) throw new BadRequestException('Informe uma justificativa com 8 a 500 caracteres.');
    const tenant = await this.database.query<{ id: string; name: string }>('SELECT id,name FROM tenants WHERE id=$1', [tenantId]);
    if (!tenant.rows[0]) throw new BadRequestException('Tenant não encontrado.');
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const { rows } = await this.database.query<{ expires_at: Date }>(`INSERT INTO platform_support_sessions (id,actor_id,tenant_id,token_hash,reason,expires_at)
      VALUES ($1,$2,$3,$4,$5,NOW()+INTERVAL '15 minutes') RETURNING expires_at`, [id, request.authUser!.id, tenantId, tokenHash, reason]);
    await this.database.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details) VALUES ($1,$2,'platform.support_session_started','success',$3::jsonb)`, [request.authUser!.id, tenantId, JSON.stringify({ supportSessionId: id, reason, readOnly: true, expiresAt: rows[0].expires_at })]);
    return { id, token, expiresAt: rows[0].expires_at, readOnly: true, tenant: tenant.rows[0] };
  }

  @Post('support-sessions/:sessionId/end')
  async endSupport(@Param('sessionId') sessionId: string, @Req() request: PlatformRequest) {
    this.assertOperator(request);
    const { rows } = await this.database.query<{ tenant_id: string; outcome: string }>(`UPDATE platform_support_sessions
      SET ended_at=LEAST(NOW(),expires_at),outcome=CASE WHEN expires_at <= NOW() THEN 'expired' ELSE 'ended' END
      WHERE id=$1 AND actor_id=$2 AND ended_at IS NULL RETURNING tenant_id,outcome`, [sessionId, request.authUser!.id]);
    if (!rows[0]) throw new BadRequestException('Sessão de suporte não encontrada ou já encerrada.');
    await this.database.query(`INSERT INTO tenant_audit_log (actor_id,tenant_id,action,outcome,details) VALUES ($1,$2,'platform.support_session_ended','success',$3::jsonb)`, [request.authUser!.id, rows[0].tenant_id, JSON.stringify({ supportSessionId: sessionId, outcome: rows[0].outcome })]);
    return { ended: true, outcome: rows[0].outcome };
  }

  @Get('support-session/current')
  async currentSupport(@Req() request: PlatformRequest) {
    const token = request.header('x-support-session');
    if (!token) throw new UnauthorizedException();
    const session = await this.tenancy.validateSupportSession(request.authUser!.id, token);
    const tenantId = session.rows[0]?.tenant_id;
    if (!tenantId) throw new ForbiddenException('Sessão de suporte expirada ou encerrada.');
    const { rows } = await this.database.query(`SELECT id,name,legal_name AS "legalName",status FROM tenants WHERE id=$1`, [tenantId]);
    return { tenant: rows[0], readOnly: true };
  }

  @Get('support-session/overview')
  async supportOverview(@Req() request: PlatformRequest) {
    const tenantId = request.supportTenantId;
    if (!tenantId) throw new ForbiddenException();
    const [members, entries, accounts, categories] = await Promise.all([
      this.database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM tenant_memberships WHERE tenant_id=$1 AND status='active'`, [tenantId]),
      this.database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM cash_book_entries WHERE tenant_id=$1 AND deleted_at IS NULL`, [tenantId]),
      this.database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM financial_accounts WHERE tenant_id=$1`, [tenantId]),
      this.database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM financial_categories WHERE tenant_id=$1`, [tenantId]),
    ]);
    return { readOnly: true, tenantId, counts: { users: Number(members.rows[0]?.count ?? 0), transactions: Number(entries.rows[0]?.count ?? 0), accounts: Number(accounts.rows[0]?.count ?? 0), categories: Number(categories.rows[0]?.count ?? 0) } };
  }

  private assertOperator(request: PlatformRequest) {
    if (!request.authUser?.id || !platformRoleHasPermission(request.authUser.role, platformTenantsManagePermission)) throw new ForbiddenException('Acesso exclusivo a operadores da plataforma Fllatech.');
  }
}
