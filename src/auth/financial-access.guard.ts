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

@Injectable()
export class FinancialAccessGuard implements CanActivate {
  constructor(private readonly permissions: PermissionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.method === 'GET' && request.path === '/') return true;
    if (
      (request.method === 'GET' && request.path === '/users/invitations/validate') ||
      (request.method === 'POST' && request.path === '/users/invitations/accept') ||
      (request.method === 'POST' && request.path === '/users/email-change/verify')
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
    if (request.method === 'GET' && request.path === '/access/me') return true;
    const permission = permissionForRequest(request.method, request.path);
    if (!permission || !(await this.permissions.has(user.id, permission))) {
      throw new ForbiddenException('Você não tem permissão para executar esta operação.');
    }
    return true;
  }
}
