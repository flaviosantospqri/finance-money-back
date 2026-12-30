import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { allPermissionIds } from './permissions.catalog.js';

@Injectable()
export class PermissionsService {
  constructor(private readonly database: DatabaseService) {}

  async roleForUser(userId: string): Promise<string | null> {
    const { rows } = await this.database.query<{ role: string }>(
      'SELECT role FROM "user" WHERE id = $1 AND COALESCE(banned, FALSE) = FALSE LIMIT 1', [userId],
    );
    return rows[0]?.role ?? null;
  }

  async permissionsForRole(roleId: string): Promise<string[]> {
    if (roleId === 'admin') return allPermissionIds;
    const { rows } = await this.database.query<{ permission_id: string }>(
      'SELECT permission_id FROM rbac_role_permissions WHERE role_id = $1', [roleId],
    );
    return rows.map((row) => row.permission_id);
  }

  async permissionsForUser(userId: string): Promise<string[]> {
    const role = await this.roleForUser(userId);
    return role ? this.permissionsForRole(role) : [];
  }

  async has(userId: string, permissionId: string): Promise<boolean> {
    if (!allPermissionIds.includes(permissionId)) return false;
    return (await this.permissionsForUser(userId)).includes(permissionId);
  }
}
