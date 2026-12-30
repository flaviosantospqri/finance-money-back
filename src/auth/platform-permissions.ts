export const platformTenantsManagePermission = 'platform.tenants.manage';

export function platformPermissionForRequest(method: string, path: string): string | null {
  if (path === '/platform/access/me' && method === 'GET') return platformTenantsManagePermission;
  if (path === '/platform/tenants' && ['GET', 'POST'].includes(method)) return platformTenantsManagePermission;
  if (path === '/platform/billing/overview' && method === 'GET') return platformTenantsManagePermission;
  if (path === '/platform/billing/provider-health' && method === 'GET') return platformTenantsManagePermission;
  if (/^\/platform\/tenants\/[0-9a-f-]+\/status$/i.test(path) && method === 'PATCH') return platformTenantsManagePermission;
  if (/^\/platform\/tenants\/[0-9a-f-]+\/(support-sessions|resend-owner-invitation)$/i.test(path) && method === 'POST') return platformTenantsManagePermission;
  if (/^\/platform\/support-sessions\/[0-9a-f-]+\/end$/i.test(path) && method === 'POST') return platformTenantsManagePermission;
  if (['/platform/support-session/current', '/platform/support-session/overview'].includes(path) && method === 'GET') return platformTenantsManagePermission;
  return null;
}

/** Better Auth's global admin role is a platform role; tenant roles do not participate. */
export function platformRoleHasPermission(role: string | undefined, permission: string): boolean {
  return role === 'admin' && permission === platformTenantsManagePermission;
}
