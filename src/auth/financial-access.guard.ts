import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from './auth.js';
import { requireFinancialAccess } from './financial-access.policy.js';
import { permissionForRequest } from './permissions.catalog.js';
import { PermissionsService } from './permissions.service.js';
import { ForbiddenException } from '@nestjs/common';
import { TenancyService } from '../tenancy/tenancy.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { UnauthorizedException } from '@nestjs/common';
import { platformPermissionForRequest, platformRoleHasPermission } from './platform-permissions.js';

@Injectable()
export class FinancialAccessGuard implements CanActivate {
  constructor(private readonly permissions: PermissionsService, private readonly tenancy: TenancyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    // Reverse proxies can preserve the public /api prefix and may append a
    // trailing slash. Authorization must compare the same canonical route in
    // both direct and proxied deployments.
    const path = request.path.replace(/^\/api(?=\/)/, '').replace(/\/+$/, '') || '/';
    if (request.method === 'GET' && path === '/') return true;
    if (path === '/billing/plans' || path === '/billing/signups' || path === '/billing/webhooks/mercadopago' || /^\/billing\/signups\/[0-9a-f-]+\/status$/i.test(path)) return true;
    if (
      (request.method === 'GET' && path === '/users/invitations/validate') ||
      (request.method === 'POST' && path === '/users/invitations/accept') ||
      (request.method === 'POST' && path === '/users/email-change/verify')
    ) return true;

    const identity = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableCookieCache: true },
    });
    const user = identity?.user as ({
      id?: string;
      role?: string;
      twoFactorEnabled?: boolean;
      banned?: boolean;
    }) | undefined;
    requireFinancialAccess(user ?? null);
    if (!user?.id) throw new ForbiddenException();
    (request as Request & { authUser?: { id: string; name?: string; email?: string; role?: string } }).authUser = {
      id: user.id, name: identity?.user.name, email: identity?.user.email, role: user.role,
    };
    // Authenticated users without a provisioned tenant still need to see the
    // state of their own billing signup and retry server-side reconciliation.
    if (request.method === 'GET' && path === '/billing/me/status') return true;
    if (path.startsWith('/platform/')) {
      const platformPermission = platformPermissionForRequest(request.method, path);
      if (!platformPermission || !platformRoleHasPermission(user.role, platformPermission)) throw new ForbiddenException('Acesso exclusivo a operadores da plataforma Fllatech.');
      if (path === '/platform/support-session/current' || path === '/platform/support-session/overview') {
        const supportToken = request.header('x-support-session');
        if (!supportToken || !/^[a-f0-9]{64}$/i.test(supportToken)) throw new UnauthorizedException('Sessão de suporte ausente ou inválida.');
        const { rows } = await this.tenancy.validateSupportSession(user.id, supportToken);
        if (!rows[0]) throw new ForbiddenException('Sessão de suporte expirada ou encerrada.');
        if (path === '/platform/support-session/overview') {
          if (request.method !== 'GET') throw new ForbiddenException('A sessão de suporte é somente leitura.');
          TenantContext.set(rows[0].tenant_id);
          (request as Request & { supportTenantId?: string }).supportTenantId = rows[0].tenant_id;
        }
      }
      return true;
    }
    if (request.method === 'GET' && path === '/tenants/mine') return true;
    const tenantId = request.header('x-tenant-id');
    const supportToken = request.header('x-support-session');
    if (supportToken) {
      const support = await this.tenancy.validateSupportSession(user.id, supportToken);
      const supportTenantId = support.rows[0]?.tenant_id;
      if (!supportTenantId || !tenantId || tenantId !== supportTenantId) throw new ForbiddenException('A sessão de suporte não autoriza este tenant.');
      if (request.method !== 'GET') throw new ForbiddenException('A sessão de suporte é somente leitura.');
      TenantContext.set(supportTenantId);
      (request as Request & { supportTenantId?: string }).supportTenantId = supportTenantId;
      return true;
    }
    if (!tenantId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(tenantId)) {
      await this.tenancy.recordDenied(user.id, null);
      throw new ForbiddenException('Selecione um tenant válido para continuar.');
    }
    const membership = await this.tenancy.requireMembership(user.id, tenantId);
    TenantContext.set(membership.tenantId);
    if (request.method === 'GET' && path === '/access/me') return true;
    const permission = permissionForRequest(request.method, path);
    const grants = await this.tenancy.permissionsForMembership(membership);
    if (!permission || !grants.includes(permission)) {
      throw new ForbiddenException('Você não tem permissão para executar esta operação.');
    }
    return true;
  }
}
