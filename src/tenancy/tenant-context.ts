import { AsyncLocalStorage } from 'node:async_hooks';

type RequestTenant = { tenantId: string | null };

/** Tenant scope is request-local and is never inferred from another request. */
export class TenantContext {
  private static readonly storage = new AsyncLocalStorage<RequestTenant>();

  static run<T>(callback: () => T): T {
    return this.storage.run({ tenantId: null }, callback);
  }

  static current(): string | null {
    return this.storage.getStore()?.tenantId ?? null;
  }

  static set(tenantId: string): void {
    const store = this.storage.getStore();
    if (!store) throw new Error('Tenant context is not initialized for this request.');
    store.tenantId = tenantId;
  }
}
