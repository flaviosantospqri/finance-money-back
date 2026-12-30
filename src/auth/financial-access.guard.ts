import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from './auth.js';
import { requireFinancialAccess } from './financial-access.policy.js';

@Injectable()
export class FinancialAccessGuard implements CanActivate {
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
    // Until workspace isolation exists, only the provisioned administrator may
    // reach the single legacy financial dataset. A normal user has no access.
    const user = identity?.user as ({
      role?: string;
      twoFactorEnabled?: boolean;
      banned?: boolean;
    }) | undefined;
    requireFinancialAccess(user ?? null);
    return true;
  }
}
