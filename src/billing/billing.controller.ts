import { Body, Controller, Get, Headers, Param, Post, Req, ForbiddenException } from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from '../auth/auth.js';
import { BillingService } from './billing.service.js';

type BillingRequest = Request & { authUser?: { id: string } };

@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('plans')
  plans() {
    return this.billing.listPlans();
  }

  @Get('me/status')
  statusForCurrentUser(@Req() request: BillingRequest) {
    const userId = request.authUser?.id;
    if (!userId) throw new ForbiddenException('Sessão autenticada não disponível.');
    return this.billing.statusForUser(userId);
  }

  @Post('signups')
  async createSignup(@Body() body: Parameters<BillingService['createSignup']>[0], @Req() request: Request) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableCookieCache: true } });
    const user = session?.user as ({ id: string; email: string; twoFactorEnabled?: boolean } | undefined);
    return this.billing.createSignup(body, user);
  }

  @Get('signups/:signupId/status')
  status(@Param('signupId') signupId: string, @Headers('x-signup-resume-token') resumeToken = '') {
    return this.billing.status(signupId, resumeToken);
  }

  @Post('webhooks/mercadopago')
  webhook(
    @Headers('x-signature') signature: string | undefined,
    @Headers('x-request-id') requestId: string | undefined,
    @Req() request: Request,
    @Body() body: Record<string, unknown>,
  ) {
    const queryId = typeof request.query['data.id'] === 'string' ? request.query['data.id'] : typeof request.query.id === 'string' ? request.query.id : undefined;
    return this.billing.handleWebhook(signature, requestId, queryId, body ?? {});
  }
}
