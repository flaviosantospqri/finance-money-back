import { Controller, Get, Req, UnauthorizedException } from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from '../auth/auth.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { TenancyService } from '../tenancy/tenancy.service.js';
import { allPermissionIds } from '../auth/permissions.catalog.js';

@Controller('access')
export class AccessController {
  constructor(private readonly tenancy: TenancyService) {}
  @Get('me')
  async current(@Req() request: Request) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableCookieCache: true } });
    if (!session?.user?.id) throw new UnauthorizedException();
    const tenantId = TenantContext.current();
    const supportTenantId = (request as Request & { supportTenantId?: string }).supportTenantId;
    if (supportTenantId) return { permissions: allPermissionIds.filter(permission => permission.endsWith('.view')), readOnly: true };
    if (!tenantId) return { permissions: [] };
    const membership = await this.tenancy.requireMembership(session.user.id, tenantId);
    await this.tenancy.recordContextSelected(session.user.id, tenantId);
    return { permissions: await this.tenancy.permissionsForMembership(membership) };
  }
}
