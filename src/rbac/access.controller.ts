import { Controller, Get, Req, UnauthorizedException } from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from '../auth/auth.js';
import { PermissionsService } from '../auth/permissions.service.js';

@Controller('access')
export class AccessController {
  constructor(private readonly permissions: PermissionsService) {}
  @Get('me')
  async current(@Req() request: Request) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableCookieCache: true } });
    if (!session?.user?.id) throw new UnauthorizedException();
    return { permissions: await this.permissions.permissionsForUser(session.user.id) };
  }
}
