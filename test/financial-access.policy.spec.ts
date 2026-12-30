import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { requireFinancialAccess } from '../src/auth/financial-access.policy.js';

describe('financial API access', () => {
  it('rejects an unauthenticated request', () => {
    expect(() => requireFinancialAccess(null)).toThrow(UnauthorizedException);
  });

  it('lets an authenticated tenant user with MFA reach tenant permission checks', () => {
    expect(() => requireFinancialAccess({ role: 'user', twoFactorEnabled: true })).not.toThrow();
  });

  it('requires MFA from the administrator', () => {
    expect(() => requireFinancialAccess({ role: 'admin', twoFactorEnabled: false })).toThrow(ForbiddenException);
  });

  it('rejects a suspended administrator', () => {
    expect(() => requireFinancialAccess({ role: 'admin', twoFactorEnabled: true, banned: true })).toThrow(ForbiddenException);
  });

  it('allows the administrator with MFA', () => {
    expect(() => requireFinancialAccess({ role: 'admin', twoFactorEnabled: true })).not.toThrow();
  });
});
