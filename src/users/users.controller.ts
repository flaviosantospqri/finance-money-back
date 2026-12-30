import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Body,
  Query,
  Req,
  ServiceUnavailableException,
  Patch,
  ForbiddenException,
  Header,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { createHash, randomBytes } from 'node:crypto';
import { IsEmail, IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { auth } from '../auth/auth.js';
import { DatabaseService } from '../database/database.service.js';
import { ZohoMailService } from '../notifications/zoho-mail.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { TenancyService } from '../tenancy/tenancy.service.js';

const provisionUser = (input: { body: { email: string; name: string; role: string; data: Record<string, unknown> } }) => (auth.api as unknown as {
  createUser(input: { body: { email: string; name: string; role: string; data: Record<string, unknown> } }): Promise<{ user: { id: string } }>;
}).createUser(input);

type UserRole = string;
type UserStatus =
  | 'Ativo'
  | 'Inativo'
  | 'Convite pendente'
  | 'Convite expirado'
  | 'Convite não enviado';

class InviteUserDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  role!: UserRole;
}

class UpdateRoleDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  role!: UserRole;
}

class UpdateProfileDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  role!: UserRole;
}

class RequestEmailChangeDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

class VerifyEmailChangeDto {
  @IsString()
  @MinLength(64)
  @MaxLength(64)
  token!: string;
}

class UpdateStatusDto {
  @IsIn([true, false])
  active!: boolean;
}

class AcceptInvitationDto {
  @IsString()
  @MinLength(64)
  @MaxLength(64)
  invitationToken!: string;

  @IsString()
  @MinLength(16)
  @MaxLength(128)
  resetToken!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  role_name?: string;
  membership_status: string;
  banned: boolean | null;
  last_access: Date | null;
  invitation_status: string | null;
  invitation_expires_at: Date | null;
};

type InvitationRow = {
  id: string;
  tenant_id: string;
  user_id: string;
  email: string;
  role: UserRole;
  tenant_role_id: string;
  status: string;
  expires_at: Date;
  last_sent_at: Date;
};

@Controller('users')
export class UsersController {
  constructor(
    private readonly database: DatabaseService,
    private readonly mailer: ZohoMailService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get()
  async list() {
    try {
      const { rows } = await this.database.query<UserRow>(`
        SELECT u.id, COALESCE(m.display_name, u.name) AS name, u.email, m.role_id AS role, r.name AS role_name, m.status AS membership_status, u.banned,
          MAX(s."updatedAt") AS last_access,
          invitation.status AS invitation_status,
          invitation.expires_at AS invitation_expires_at
        FROM "user" u
        JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $1
        JOIN tenant_roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
        LEFT JOIN session s ON s."userId" = u.id
        LEFT JOIN LATERAL (
          SELECT i.status, i.expires_at
          FROM user_invitations i
          WHERE i.user_id = u.id AND i.tenant_id = $1
          ORDER BY i.created_at DESC
          LIMIT 1
        ) invitation ON TRUE
        GROUP BY u.id, r.name, m.status, invitation.status, invitation.expires_at
        ORDER BY u.name ASC, u.email ASC
      `, [TenantContext.current()]);
      return rows.map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        roleId: user.role,
        role: user.role_name ?? user.role,
        status: this.statusOf(user),
        lastAccess: user.last_access?.toISOString() ?? null,
      }));
    } catch {
      throw new ServiceUnavailableException('Não foi possível carregar os usuários.');
    }
  }

  @Get('roles')
  async listRoles() {
    const { rows } = await this.database.query<{ id: string; name: string; is_system: boolean }>(
      'SELECT id, name, is_system FROM tenant_roles WHERE tenant_id = $1 ORDER BY is_system DESC, name ASC',
      [TenantContext.current()],
    );
    return rows.map((role) => ({ id: role.id, name: role.name, isSystem: role.is_system }));
  }

  @Post('invitations')
  async invite(@Body() input: InviteUserDto, @Req() request: Request) {
    const actor = await this.actor(request);
    await this.assertRoleGrant(actor.id, input.role);
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    if (name.length < 2) throw new BadRequestException('Informe o nome completo.');
    const existing = await this.database.query<{
      id: string;
      banned: boolean | null;
      ban_reason: string | null;
      membership_status: string | null;
      invitation_status: string | null;
      invitation_expires_at: Date | null;
    }>(`
      SELECT u.id, u.banned, u.banReason AS ban_reason, m.status AS membership_status, invitation.status AS invitation_status,
        invitation.expires_at AS invitation_expires_at
      FROM "user" u
      LEFT JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $2
      LEFT JOIN LATERAL (
        SELECT i.status, i.expires_at
        FROM user_invitations i WHERE i.user_id = u.id AND i.tenant_id = $2
        ORDER BY i.created_at DESC LIMIT 1
      ) invitation ON TRUE
      WHERE LOWER(u.email) = $1
      LIMIT 1
    `, [email, TenantContext.current()]);
    const current = existing.rows[0];
    if (current?.membership_status === 'active') {
      throw new ConflictException('Não foi possível criar um convite para este endereço.');
    }
    if (current?.banned && !(current.ban_reason === 'Convite de primeiro acesso pendente'
      && ['pending', 'delivery_failed'].includes(current.invitation_status ?? ''))) {
      throw new ConflictException('A conta de identidade está suspensa globalmente e não pode ser reativada por um convite de tenant.');
    }
    if (current && current.invitation_status === 'pending'
      && current.invitation_expires_at
      && new Date(current.invitation_expires_at).getTime() > Date.now()) {
      throw new ConflictException('Já existe um convite pendente para este endereço.');
    }
    if (current?.invitation_status && !['delivery_failed', 'revoked', 'pending'].includes(current.invitation_status)) {
      throw new ConflictException('A conta existente não pode ser convertida em convite.');
    }
    await this.enforceInviteRate(actor.id);

    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    let userId = current?.id;
    if (!userId) {
      try {
        const created = await provisionUser({
          body: {
            email,
            name,
            // Tenant roles must never become Better Auth platform roles.
            role: 'user',
            data: { banned: true, banReason: 'Convite de primeiro acesso pendente' },
          },
        });
        userId = created.user.id;
      } catch {
        throw new ConflictException('Não foi possível criar a conta para este convite.');
      }
    }

    try {
      await this.database.transaction(async (client) => {
        await client.query(`DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1`, [userId]);
        await client.query(`
          INSERT INTO user_invitations
            (tenant_id, tenant_role_id, user_id, email, role, status, token_hash, created_by, expires_at)
          VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8)
          ON CONFLICT (tenant_id, user_id) DO UPDATE SET
            tenant_role_id = EXCLUDED.tenant_role_id, email = EXCLUDED.email, role = EXCLUDED.role,
            status = 'pending', token_hash = EXCLUDED.token_hash, created_by = EXCLUDED.created_by,
            created_at = NOW(), expires_at = EXCLUDED.expires_at, last_sent_at = NOW(),
            accepted_at = NULL, updated_at = NOW()
        `, [TenantContext.current(), input.role, userId, email, input.role === 'tenant_admin' ? 'admin' : 'user', tokenHash, actor.id, expiresAt]);
        await client.query(`
          INSERT INTO tenant_memberships (tenant_id, user_id, display_name, role_id, status, revoked_at)
          VALUES ($1, $2, $3, $4, 'revoked', NOW())
          ON CONFLICT (tenant_id, user_id) DO UPDATE SET display_name = EXCLUDED.display_name, role_id = EXCLUDED.role_id, status = 'revoked', revoked_at = NOW(), updated_at = NOW()
        `, [TenantContext.current(), userId, name, input.role]);
        await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.invited', 'success', $3::jsonb)`, [actor.id, TenantContext.current(), JSON.stringify({ roleId: input.role })]);
      });
    } catch {
      if (!current && userId) {
        try {
          await this.database.query('UPDATE "user" SET banned = TRUE, "updatedAt" = NOW() WHERE id = $1', [userId]);
        } catch {
          // The account remains banned; it cannot access the application.
        }
      }
      throw new ServiceUnavailableException('Não foi possível registrar o convite.');
    }

    try {
      await this.sendFirstAccess(email, token, request);
    } catch {
      await this.database.query(`
        UPDATE user_invitations
        SET status = 'delivery_failed', token_hash = NULL, updated_at = NOW()
        WHERE tenant_id = $3 AND user_id = $1 AND token_hash = $2
      `, [userId, tokenHash, TenantContext.current()]);
      await this.clearResetTokens(userId);
      throw new ServiceUnavailableException(
        'O convite foi registrado, mas o serviço de e-mail não confirmou o envio. Tente novamente.',
      );
    }
    return { success: true };
  }

  @Post(':userId/resend-invitation')
  async resendInvitation(@Param('userId') userId: string, @Req() request: Request) {
    const actor = await this.actor(request);
    const { rows } = await this.database.query<InvitationRow>(`
      SELECT id, tenant_id, user_id, email, role, tenant_role_id, status, expires_at, last_sent_at
      FROM user_invitations WHERE tenant_id = $1 AND user_id = $2 LIMIT 1
    `, [TenantContext.current(), userId]);
    const invitation = rows[0];
    if (!invitation || invitation.status !== 'pending'
      || new Date(invitation.expires_at).getTime() <= Date.now()) {
      throw new ConflictException('Este convite não pode ser reenviado. Gere um novo convite para a conta.');
    }
    if (Date.now() - new Date(invitation.last_sent_at).getTime() < 60_000) {
      throw new HttpException('Aguarde um minuto antes de reenviar este convite.', 429);
    }
    await this.enforceInviteRate(actor.id);

    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.database.transaction(async (client) => {
      const locked = await client.query<{ last_sent_at: Date; status: string; expires_at: Date }>(`
        SELECT last_sent_at, status, expires_at FROM user_invitations
        WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE
      `, [TenantContext.current(), userId]);
      const current = locked.rows[0];
      if (!current || current.status !== 'pending' || new Date(current.expires_at).getTime() <= Date.now()) {
        throw new ConflictException('Este convite não pode ser reenviado. Gere um novo convite para a conta.');
      }
      if (Date.now() - new Date(current.last_sent_at).getTime() < 60_000) {
        throw new HttpException('Aguarde um minuto antes de reenviar este convite.', 429);
      }
      await client.query(
        `DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1`,
        [userId],
      );
      await client.query(`
        UPDATE user_invitations
        SET token_hash = $2, expires_at = $3, last_sent_at = NOW(), updated_at = NOW()
        WHERE tenant_id = $4 AND user_id = $1 AND status = 'pending'
      `, [userId, tokenHash, expiresAt, TenantContext.current()]);
    });
    try {
      await this.sendFirstAccess(invitation.email, token, request);
    } catch {
      await this.database.query(`
        UPDATE user_invitations
        SET status = 'delivery_failed', token_hash = NULL, updated_at = NOW()
        WHERE tenant_id = $3 AND user_id = $1 AND token_hash = $2
      `, [userId, tokenHash, TenantContext.current()]);
      await this.clearResetTokens(userId);
      throw new ServiceUnavailableException('O serviço de e-mail não confirmou o reenvio.');
    }
    return { success: true };
  }

  @Patch(':userId/profile')
  async updateProfile(
    @Param('userId') userId: string,
    @Body() input: UpdateProfileDto,
    @Req() request: Request,
  ) {
    const actor = await this.actor(request);
    if (actor.id === userId) throw new BadRequestException('Você não pode editar o próprio usuário por esta tela.');
    const name = input.name.trim();
    if (name.length < 2) throw new BadRequestException('Informe o nome completo do usuário.');
    const target = await this.getTarget(userId);
    try {
      await this.database.transaction(async (client) => {
        if (target.role === 'tenant_admin' && input.role !== 'tenant_admin') {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user-management-admin-invariant']);
          await this.ensureAnotherAdmin(client, userId);
        }
        await this.assertRoleGrant(actor.id, input.role);
        await client.query('UPDATE tenant_memberships SET display_name = $3, role_id = $4, updated_at = NOW() WHERE tenant_id = $1 AND user_id = $2', [TenantContext.current(), userId, name, input.role]);
        await client.query(`
          UPDATE user_invitations SET role = $3, tenant_role_id = $4, updated_at = NOW()
          WHERE tenant_id = $1 AND user_id = $2 AND status IN ('pending', 'delivery_failed')
        `, [TenantContext.current(), userId, input.role === 'tenant_admin' ? 'admin' : 'user', input.role]);
        await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.profile_updated', 'success', $3::jsonb)`, [actor.id, TenantContext.current(), JSON.stringify({ roleId: input.role })]);
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Não foi possível salvar os dados do usuário.');
    }
    return { success: true };
  }

  @Post(':userId/email-change')
  async requestEmailChange(
    @Param('userId') userId: string,
    @Body() input: RequestEmailChangeDto,
    @Req() request: Request,
  ) {
    const actor = await this.actor(request);
    if (actor.id === userId) throw new BadRequestException('Você não pode alterar o próprio e-mail por esta tela.');
    const target = await this.getTarget(userId);
    const memberships = await this.database.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM tenant_memberships WHERE user_id = $1', [userId],
    );
    if (Number(memberships.rows[0]?.count ?? 0) > 1) {
      throw new ConflictException('O e-mail identifica a conta global e não pode ser alterado por um único tenant quando há outros vínculos.');
    }
    const email = input.email.trim().toLowerCase();
    if (email === target.email.toLowerCase()) {
      await this.database.query('DELETE FROM user_email_change_requests WHERE tenant_id = $1 AND user_id = $2', [TenantContext.current(), userId]);
      return { success: true, pending: false };
    }
    const duplicate = await this.database.query<{ id: string }>(`
      SELECT id FROM "user" WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1
    `, [email, userId]);
    if (duplicate.rows[0]) throw new ConflictException('Este e-mail já está associado a outra conta.');

    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.database.transaction(async (client) => {
      await client.query('DELETE FROM user_email_change_requests WHERE tenant_id = $1 AND user_id = $2', [TenantContext.current(), userId]);
      await client.query(`
        INSERT INTO user_email_change_requests (tenant_id, user_id, new_email, token_hash, created_by, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [TenantContext.current(), userId, email, tokenHash, actor.id, expiresAt]);
      await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.email_change_requested', 'success', '{}'::jsonb)`, [actor.id, TenantContext.current()]);
    });

    try {
      const verificationUrl = new URL('/verify-email-change', this.frontendOrigin(request));
      verificationUrl.searchParams.set('token', token);
      const safeName = target.name.replace(/[<>]/g, '');
      await this.mailer.send({
        to: email,
        subject: 'Confirme a alteração do seu e-mail no FllaMoney',
        text: `Olá, ${safeName}. Um administrador solicitou a alteração do e-mail de acesso da sua conta FllaMoney para este endereço. Confirme o endereço neste link: ${verificationUrl.toString()}\n\nO link expira em uma hora. Se você não esperava esta alteração, ignore esta mensagem e avise o administrador.`,
        html: `<p>Olá, ${safeName}.</p><p>Um administrador solicitou a alteração do e-mail de acesso da sua conta FllaMoney para este endereço.</p><p><a href="${verificationUrl.toString()}">Confirmar novo e-mail</a></p><p>O link expira em uma hora. Se você não esperava esta alteração, ignore esta mensagem e avise o administrador.</p>`,
      });
    } catch {
      await this.database.query('DELETE FROM user_email_change_requests WHERE tenant_id = $1 AND user_id = $2 AND token_hash = $3', [TenantContext.current(), userId, tokenHash]);
      throw new ServiceUnavailableException('Não foi possível enviar a confirmação para o novo e-mail.');
    }
    return { success: true, pending: true };
  }

  @Post('email-change/verify')
  async verifyEmailChange(@Body() input: VerifyEmailChangeDto) {
    if (!this.isValidToken(input.token)) throw new BadRequestException('Este link é inválido ou expirou.');
    const tokenHash = this.hashToken(input.token);
    const newInvitationToken = randomBytes(32).toString('hex');
    const newInvitationTokenHash = this.hashToken(newInvitationToken);
    const newInvitationExpiry = new Date(Date.now() + 60 * 60 * 1000);
    let result: { alreadyConfirmed: boolean; pendingInvitation: { userId: string; email: string } | null };
    try {
      result = await this.database.transaction(async (client) => {
        const request = await client.query<{
          id: string;
          tenant_id: string;
          user_id: string;
          new_email: string;
          expires_at: Date;
          consumed_at: Date | null;
        }>(`
          SELECT id, tenant_id, user_id, new_email, expires_at, consumed_at
          FROM user_email_change_requests
          WHERE token_hash = $1
          FOR UPDATE
        `, [tokenHash]);
        const emailChange = request.rows[0];
        if (emailChange?.consumed_at) {
          return { alreadyConfirmed: true, pendingInvitation: null };
        }
        if (!emailChange || new Date(emailChange.expires_at).getTime() <= Date.now()) {
          throw new BadRequestException('Este link é inválido ou expirou. Solicite uma nova confirmação ao administrador.');
        }
        TenantContext.set(emailChange.tenant_id);
        const duplicate = await client.query<{ id: string }>(`
          SELECT id FROM "user" WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1
        `, [emailChange.new_email.toLowerCase(), emailChange.user_id]);
        if (duplicate.rows[0]) throw new ConflictException('Este e-mail já está associado a outra conta.');

        await client.query(`
          UPDATE "user" SET email = $2, "emailVerified" = TRUE, "updatedAt" = NOW()
          WHERE id = $1
        `, [emailChange.user_id, emailChange.new_email]);
        await client.query('DELETE FROM session WHERE "userId" = $1', [emailChange.user_id]);
        await client.query('UPDATE user_email_change_requests SET consumed_at = NOW() WHERE tenant_id = $1 AND id = $2', [emailChange.tenant_id, emailChange.id]);

        const invitation = await client.query<{ status: string }>(`
          SELECT status FROM user_invitations WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE
        `, [emailChange.tenant_id, emailChange.user_id]);
        let pendingInvitation: { userId: string; email: string } | null = null;
        if (invitation.rows[0] && invitation.rows[0].status !== 'accepted') {
          await client.query(`
            DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1
          `, [emailChange.user_id]);
          await client.query(`
            UPDATE user_invitations
            SET email = $3, status = 'pending', token_hash = $4, expires_at = $5,
              last_sent_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND user_id = $2
          `, [emailChange.tenant_id, emailChange.user_id, emailChange.new_email, newInvitationTokenHash, newInvitationExpiry]);
          pendingInvitation = { userId: emailChange.user_id, email: emailChange.new_email };
        }
        return { alreadyConfirmed: false, pendingInvitation };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Não foi possível confirmar o novo e-mail.');
    }

    if (result.alreadyConfirmed) return { success: true, alreadyConfirmed: true, invitationDelivery: null };

    const { pendingInvitation } = result;
    if (pendingInvitation) {
      try {
        await this.sendFirstAccess(pendingInvitation.email, newInvitationToken);
      } catch {
        await this.database.query(`
          UPDATE user_invitations SET status = 'delivery_failed', token_hash = NULL, updated_at = NOW()
          WHERE tenant_id = $3 AND user_id = $1 AND token_hash = $2
        `, [pendingInvitation.userId, newInvitationTokenHash, TenantContext.current()]);
        await this.clearResetTokens(pendingInvitation.userId);
        return { success: true, invitationDelivery: 'failed' };
      }
    }
    return { success: true, invitationDelivery: pendingInvitation ? 'sent' : null };
  }

  @Patch(':userId/role')
  async updateRole(
    @Param('userId') userId: string,
    @Body() input: UpdateRoleDto,
    @Req() request: Request,
  ) {
    const actor = await this.actor(request);
    if (actor.id === userId) throw new BadRequestException('Você não pode alterar o próprio perfil.');
    const target = await this.getTarget(userId);
    await this.assertRoleGrant(actor.id, input.role);
    try {
      await this.database.transaction(async (client) => {
        if (target.role === 'tenant_admin' && input.role !== 'tenant_admin') {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user-management-admin-invariant']);
          await this.ensureAnotherAdmin(client, userId);
        }
        await client.query('UPDATE tenant_memberships SET role_id = $3, updated_at = NOW() WHERE tenant_id = $1 AND user_id = $2 AND status = \'active\'', [TenantContext.current(), userId, input.role]);
        await client.query(`
          UPDATE user_invitations SET role = $3, tenant_role_id = $4, updated_at = NOW()
          WHERE tenant_id = $1 AND user_id = $2 AND status IN ('pending', 'delivery_failed')
        `, [TenantContext.current(), userId, input.role === 'tenant_admin' ? 'admin' : 'user', input.role]);
        await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.role_changed', 'success', $3::jsonb)`, [actor.id, TenantContext.current(), JSON.stringify({ roleId: input.role })]);
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Não foi possível atualizar o perfil de acesso.');
    }
    return { success: true };
  }

  @Patch(':userId/status')
  async updateStatus(
    @Param('userId') userId: string,
    @Body() input: UpdateStatusDto,
    @Req() request: Request,
  ) {
    const actor = await this.actor(request);
    if (actor.id === userId) throw new BadRequestException('Você não pode desativar ou reativar a própria conta.');
    const target = await this.getTarget(userId);
    if (input.active && target.banned) throw new ConflictException('A identidade está suspensa globalmente. Um administrador da plataforma precisa resolver essa suspensão.');
    try {
      await this.database.transaction(async (client) => {
        if (input.active) {
          await client.query(`UPDATE tenant_memberships SET status = 'active', revoked_at = NULL, updated_at = NOW() WHERE tenant_id = $1 AND user_id = $2`, [TenantContext.current(), userId]);
          await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.activated', 'success', '{}'::jsonb)`, [actor.id, TenantContext.current()]);
        } else {
          if (target.role === 'tenant_admin') {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user-management-admin-invariant']);
            await this.ensureAnotherAdmin(client, userId);
          }
          await client.query(`UPDATE tenant_memberships SET status = 'revoked', revoked_at = NOW(), updated_at = NOW() WHERE tenant_id = $1 AND user_id = $2`, [TenantContext.current(), userId]);
          await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, 'membership.revoked', 'success', '{}'::jsonb)`, [actor.id, TenantContext.current()]);
        }
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Não foi possível alterar o status do usuário.');
    }
    return { success: true };
  }

  @Get('invitations/validate')
  @Header('Cache-Control', 'no-store, private')
  validateInvitation(@Query('token') token: string) {
    if (!this.isValidToken(token)) throw new BadRequestException('Este convite é inválido ou expirou.');
    return this.database.query<{ name: string; email: string }>(`
      SELECT u.name, i.email
      FROM user_invitations i
      JOIN "user" u ON u.id = i.user_id
      WHERE i.token_hash = $1 AND i.status = 'pending' AND i.expires_at > NOW()
      LIMIT 1
    `, [this.hashToken(token)]).then(({ rows }) => {
      const invite = rows[0];
      if (!invite) throw new BadRequestException('Este convite é inválido ou expirou.');
      return { name: invite.name, email: invite.email };
    });
  }

  @Post('invitations/accept')
  async acceptInvitation(@Body() input: AcceptInvitationDto) {
    if (!this.isValidToken(input.invitationToken)) {
      throw new BadRequestException('Este convite é inválido ou expirou.');
    }
    if (!this.isStrongPassword(input.password)) {
      throw new BadRequestException('Use ao menos 8 caracteres com letras, números e símbolos.');
    }
    const tokenHash = this.hashToken(input.invitationToken);
    const { rows } = await this.database.query<InvitationRow>(`
      SELECT id, tenant_id, user_id, email, role, tenant_role_id, status, expires_at, last_sent_at
      FROM user_invitations
      WHERE token_hash = $1 AND status = 'pending' AND expires_at > NOW()
      LIMIT 1
    `, [tokenHash]);
    const invitation = rows[0];
    if (!invitation) throw new BadRequestException('Este convite é inválido ou expirou.');
    TenantContext.set(invitation.tenant_id);

    const resetToken = await this.database.query<{ value: string }>(`
      SELECT value FROM verification
      WHERE identifier = $1 AND value = $2 AND "expiresAt" > NOW()
      LIMIT 1
    `, [`reset-password:${input.resetToken}`, invitation.user_id]);
    if (!resetToken.rows[0]) throw new BadRequestException('Este convite é inválido ou expirou.');
    try {
      await auth.api.resetPassword({
        body: { token: input.resetToken, newPassword: input.password },
      });
    } catch {
      throw new BadRequestException('Este convite é inválido ou expirou.');
    }

    try {
      await this.database.transaction(async (client) => {
        const locked = await client.query<{ id: string }>(`
          SELECT id FROM user_invitations
          WHERE id = $1 AND token_hash = $2 AND status = 'pending' AND expires_at > NOW()
          FOR UPDATE
        `, [invitation.id, tokenHash]);
        if (!locked.rows[0]) throw new BadRequestException('Este convite é inválido ou expirou.');
        await client.query(`
          UPDATE "user" SET banned = FALSE, banReason = NULL, banExpires = NULL, "updatedAt" = NOW()
          WHERE id = $1
        `, [invitation.user_id]);
        await client.query(`
          UPDATE user_invitations
          SET status = 'accepted', token_hash = NULL, accepted_at = NOW(), updated_at = NOW()
          WHERE id = $1
        `, [invitation.id]);
        await client.query(`UPDATE tenant_memberships SET role_id = $3, status = 'active', revoked_at = NULL, updated_at = NOW() WHERE tenant_id = $1 AND user_id = $2`, [invitation.tenant_id, invitation.user_id, invitation.tenant_role_id]);
        await client.query(`INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES (NULL, $1, 'membership.invitation_accepted', 'success', '{}'::jsonb)`, [invitation.tenant_id]);
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Não foi possível concluir o primeiro acesso. Tente novamente.');
    }
    return { success: true };
  }

  private statusOf(user: UserRow): UserStatus {
    if (user.invitation_status === 'pending' && user.invitation_expires_at
      && new Date(user.invitation_expires_at).getTime() <= Date.now()) return 'Convite expirado';
    if (user.invitation_status === 'pending') return 'Convite pendente';
    if (user.invitation_status === 'delivery_failed') return 'Convite não enviado';
    return user.membership_status !== 'active' || user.banned ? 'Inativo' : 'Ativo';
  }

  private async actor(request: Request) {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableCookieCache: true },
    });
    const user = session?.user as ({ id: string; name: string; email: string } & {
      role?: string;
      banned?: boolean;
      twoFactorEnabled?: boolean;
    }) | undefined;
    if (!user || user.banned) {
      throw new ForbiddenException('Você não pode gerenciar usuários.');
    }
    if (!user.twoFactorEnabled) {
      throw new ForbiddenException('Configure o MFA para gerenciar usuários.');
    }
    const membership = await this.tenancy.requireMembership(user.id, TenantContext.current() ?? '');
    if (!(await this.tenancy.permissionsForMembership(membership)).includes('users.manage')) {
      throw new ForbiddenException('Você não pode gerenciar usuários.');
    }
    return user;
  }

  private async assertRoleGrant(actorId: string, roleId: string) {
    const tenantId = TenantContext.current();
    const role = await this.database.query<{ id: string }>('SELECT id FROM tenant_roles WHERE tenant_id = $1 AND id = $2', [tenantId, roleId]);
    if (!role.rows[0]) throw new BadRequestException('Selecione um perfil existente.');
    const grants = await this.tenancy.permissionsForMembership(await this.tenancy.requireMembership(actorId, tenantId ?? ''));
    const roleGrants = await this.database.query<{ permission_id: string }>('SELECT permission_id FROM tenant_role_permissions WHERE tenant_id = $1 AND role_id = $2', [tenantId, roleId]);
    const allowed = grants;
    if (roleGrants.rows.some(({ permission_id }) => !allowed.includes(permission_id))) {
      throw new ForbiddenException('Você não pode atribuir um perfil com permissões superiores às suas.');
    }
  }

  private async getTarget(userId: string) {
    const { rows } = await this.database.query<{
      id: string;
      name: string;
      email: string;
      role: UserRole;
      banned: boolean | null;
    }>(`SELECT u.id, COALESCE(m.display_name, u.name) AS name, u.email, m.role_id AS role, u.banned FROM "user" u JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $2 WHERE u.id = $1 LIMIT 1`, [userId, TenantContext.current()]);
    const target = rows[0];
    if (!target) throw new NotFoundException('Usuário não encontrado.');
    return target;
  }

  private frontendOrigin(request?: Request) {
    const configuredOrigins = (process.env.FRONTEND_ORIGIN ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        try { return new URL(value).origin } catch { return '' }
      });
    const requestedOrigin = request?.get('origin');
    const origin = requestedOrigin && configuredOrigins.includes(requestedOrigin)
      ? requestedOrigin
      : configuredOrigins.find((value) => value.startsWith('https://'));
    if (!origin) throw new ServiceUnavailableException('A origem do frontend não está configurada.');
    return origin;
  }

  private async ensureAnotherAdmin(client: PoolClient, userId: string) {
    const { rows } = await client.query<{ count: string }>(`
      SELECT COUNT(*)::text AS count FROM tenant_memberships
      WHERE tenant_id = $1 AND role_id = 'tenant_admin' AND status = 'active' AND user_id <> $2
    `, [TenantContext.current(), userId]);
    if (Number(rows[0]?.count ?? '0') < 1) {
      throw new ConflictException('A operação manteria o sistema sem um administrador ativo.');
    }
  }

  private async enforceInviteRate(actorId: string) {
    await this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`user-invites:${actorId}`]);
      const { rows } = await client.query<{ count: string }>(`
        SELECT COUNT(*)::text AS count FROM user_invitation_delivery_attempts
        WHERE tenant_id = $1 AND actor_id = $2 AND attempted_at > NOW() - INTERVAL '1 hour'
      `, [TenantContext.current(), actorId]);
      if (Number(rows[0]?.count ?? '0') >= 10) {
        throw new HttpException('Limite de convites atingido. Tente novamente mais tarde.', 429);
      }
      await client.query('INSERT INTO user_invitation_delivery_attempts (tenant_id, actor_id) VALUES ($1, $2)', [TenantContext.current(), actorId]);
    });
  }

  private async sendFirstAccess(email: string, invitationToken: string, request?: Request) {
    const redirectTo = new URL('/accept-invitation', this.frontendOrigin(request));
    redirectTo.searchParams.set('invitation', invitationToken);
    const result = await auth.api.requestPasswordReset({
      headers: fromNodeHeaders(request?.headers ?? {}),
      body: { email, redirectTo: redirectTo.toString() },
    });
    if (!result.status) throw new ServiceUnavailableException('O serviço de e-mail não confirmou o envio.');
  }

  private async clearResetTokens(userId: string) {
    await this.database.query(
      `DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1`,
      [userId],
    );
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private isValidToken(token: string) {
    return typeof token === 'string' && /^[a-f0-9]{64}$/i.test(token);
  }

  private isStrongPassword(password: string) {
    return password.length >= 8 && password.length <= 128
      && /\p{L}/u.test(password) && /\p{N}/u.test(password)
      && /[^\p{L}\p{N}\s]/u.test(password);
  }
}
