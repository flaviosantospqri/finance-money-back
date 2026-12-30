import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { TenancyService } from './tenancy.service.js';

type AuthenticatedRequest = Request & { authUser?: { id: string } };

@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenancy: TenancyService) {}

  @Get('mine')
  listMine(@Req() request: AuthenticatedRequest) {
    return this.tenancy.listForUser(request.authUser!.id);
  }
}
