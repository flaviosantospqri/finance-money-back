import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Req, UsePipes, ValidationPipe } from '@nestjs/common';
import { IsArray, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { randomUUID } from 'node:crypto';
import { auth } from '../auth/auth.js';
import { allPermissionIds, permissionCatalog } from '../auth/permissions.catalog.js';
import { DatabaseService } from '../database/database.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { TenancyService } from '../tenancy/tenancy.service.js';

class SaveRoleDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsString() @MaxLength(240) description!: string;
  @IsArray() @IsString({ each: true }) permissions!: string[];
}

@Controller('rbac')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class RbacController {
  constructor(private readonly database: DatabaseService, private readonly tenancy: TenancyService) {}

  @Get('permissions')
  catalog() { return permissionCatalog; }

  @Get('roles')
  async roles() {
    const tenantId = this.requireTenant();
    const { rows } = await this.database.query<{ id: string; name: string; description: string; is_system: boolean; permission_ids: string[]; user_count: number }>(`
      SELECT r.id, r.name, r.description, r.is_system,
        COALESCE(array_agg(rp.permission_id) FILTER (WHERE rp.permission_id IS NOT NULL), ARRAY[]::text[]) AS permission_ids,
        (SELECT COUNT(*)::int FROM tenant_memberships m WHERE m.tenant_id = r.tenant_id AND m.role_id = r.id AND m.status = 'active') AS user_count
      FROM tenant_roles r LEFT JOIN tenant_role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id
      WHERE r.tenant_id = $1
      GROUP BY r.tenant_id, r.id ORDER BY r.is_system DESC, r.name ASC
    `, [tenantId]);
    return rows.map((row) => ({ id: row.id, name: row.name, description: row.description, isSystem: row.is_system, permissionIds: row.permission_ids, userCount: row.user_count }));
  }

  @Post('roles')
  async create(@Body() input: SaveRoleDto, @Req() request: Request) {
    const actor = await this.actor(request);
    const tenantId = this.requireTenant();
    const name = input.name.trim();
    if (name.length < 2) throw new ConflictException('O nome do perfil precisa ter ao menos dois caracteres.');
    const allowed = await this.tenancy.permissionsForMembership(actor.membership);
    this.validatePermissionSubset(input.permissions, allowed);
    const id = `custom_${randomUUID()}`;
    try {
      await this.database.transaction(async (client) => {
        await client.query('INSERT INTO tenant_roles (tenant_id, id, name, description) VALUES ($1, $2, $3, $4)', [tenantId, id, name, input.description.trim()]);
        for (const permission of new Set(input.permissions)) await client.query('INSERT INTO tenant_role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)', [tenantId, id, permission]);
        await client.query('INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, $3, $4, $5::jsonb)', [actor.id, tenantId, 'role.created', 'success', JSON.stringify({ roleId: id, name, permissions: [...new Set(input.permissions)] })]);
      });
    } catch (error) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Já existe um perfil com esse nome.'); throw error; }
    return { id };
  }

  @Put('roles/:id')
  async update(@Param('id') id: string, @Body() input: SaveRoleDto, @Req() request: Request) {
    const actor = await this.actor(request);
    const tenantId = this.requireTenant();
    if (id === 'tenant_admin' || id === 'tenant_user') throw new ForbiddenException('Os perfis padrão são protegidos.');
    const name = input.name.trim();
    if (name.length < 2) throw new ConflictException('O nome do perfil precisa ter ao menos dois caracteres.');
    this.validatePermissionSubset(input.permissions, await this.tenancy.permissionsForMembership(actor.membership));
    try {
      const updated = await this.database.transaction(async (client) => {
        const result = await client.query('UPDATE tenant_roles SET name = $3, description = $4, updated_at = NOW() WHERE tenant_id = $1 AND id = $2 AND is_system = FALSE', [tenantId, id, name, input.description.trim()]);
        if (!result.rowCount) return false;
        const previous = await client.query<{ permission_id: string }>('SELECT permission_id FROM tenant_role_permissions WHERE tenant_id = $1 AND role_id = $2', [tenantId, id]);
        const previousIds = previous.rows.map((row) => row.permission_id);
        const nextIds = [...new Set(input.permissions)];
        await client.query('DELETE FROM tenant_role_permissions WHERE tenant_id = $1 AND role_id = $2', [tenantId, id]);
        for (const permission of nextIds) await client.query('INSERT INTO tenant_role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)', [tenantId, id, permission]);
        await client.query('INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, $3, $4, $5::jsonb)', [actor.id, tenantId, 'role.updated', 'success', JSON.stringify({ roleId: id, name, granted: nextIds.filter((permission) => !previousIds.includes(permission)), removed: previousIds.filter((permission) => !nextIds.includes(permission)) })]);
        return true;
      });
      if (!updated) throw new NotFoundException('Perfil não encontrado.');
    } catch (error) { if (error instanceof NotFoundException || error instanceof ForbiddenException) throw error; if ((error as { code?: string }).code === '23505') throw new ConflictException('Já existe um perfil com esse nome.'); throw error; }
    return { success: true };
  }

  @Delete('roles/:id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = await this.actor(request);
    const tenantId = this.requireTenant();
    if (id === 'tenant_admin' || id === 'tenant_user') throw new ForbiddenException('Os perfis padrão não podem ser excluídos.');
    const count = await this.database.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM tenant_memberships WHERE tenant_id = $1 AND role_id = $2 AND status = 'active'", [tenantId, id]);
    if (Number(count.rows[0]?.count ?? 0) > 0) throw new ConflictException('Este perfil está atribuído a usuários e não pode ser excluído.');
    const deleted = await this.database.transaction(async (client) => {
      const details = await client.query<{ name: string }>('SELECT name FROM tenant_roles WHERE tenant_id = $1 AND id = $2 AND is_system = FALSE FOR UPDATE', [tenantId, id]);
      if (!details.rows[0]) return false;
      await client.query('INSERT INTO tenant_audit_log (actor_id, tenant_id, action, outcome, details) VALUES ($1, $2, $3, $4, $5::jsonb)', [actor.id, tenantId, 'role.deleted', 'success', JSON.stringify({ roleId: id, name: details.rows[0].name })]);
      const result = await client.query('DELETE FROM tenant_roles WHERE tenant_id = $1 AND id = $2 AND is_system = FALSE', [tenantId, id]);
      return Boolean(result.rowCount);
    });
    if (!deleted) throw new NotFoundException('Perfil não encontrado.');
    return { success: true };
  }

  private async actor(request: Request) {
    const identity = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableCookieCache: true } });
    const user = identity?.user as { id?: string } | undefined;
    const tenantId = this.requireTenant();
    if (!user?.id) throw new ForbiddenException('Sessão inválida.');
    const membership = await this.tenancy.requireMembership(user.id, tenantId);
    return { id: user.id, membership };
  }

  private requireTenant() {
    const tenantId = TenantContext.current();
    if (!tenantId) throw new ForbiddenException('Selecione um tenant para continuar.');
    return tenantId;
  }

  private validatePermissionSubset(requested: string[], allowed: string[]) {
    if (requested.some((permission) => !allPermissionIds.includes(permission))) throw new ConflictException('O perfil contém permissões desconhecidas.');
    if (requested.some((permission) => !allowed.includes(permission))) throw new ForbiddenException('Você não pode conceder permissões que não possui.');
  }
}
