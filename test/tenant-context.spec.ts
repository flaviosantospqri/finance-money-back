import { describe, expect, it } from 'vitest';
import { TenantContext } from '../src/tenancy/tenant-context.js';

describe('request-local tenant context', () => {
  it('starts empty and does not leak between concurrent requests', async () => {
    const readTenantAfterYield = (tenantId: string) => TenantContext.run(async () => {
      expect(TenantContext.current()).toBeNull();
      TenantContext.set(tenantId);
      await Promise.resolve();
      return TenantContext.current();
    });

    await expect(Promise.all([readTenantAfterYield('tenant-a'), readTenantAfterYield('tenant-b')]))
      .resolves.toEqual(['tenant-a', 'tenant-b']);
    expect(TenantContext.current()).toBeNull();
  });

  it('does not provide a fallback outside an initialized request', () => {
    expect(TenantContext.current()).toBeNull();
    expect(() => TenantContext.set('tenant-a')).toThrow('Tenant context is not initialized');
  });
});
