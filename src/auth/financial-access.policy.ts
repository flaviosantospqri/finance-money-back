import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

export function requireFinancialAccess(
  user: { role?: string | null; twoFactorEnabled?: boolean | null; banned?: boolean | null } | null,
): void {
  if (!user) throw new UnauthorizedException('Faça login para continuar.');
  if (user.banned) throw new ForbiddenException('Acesso da conta suspenso.');
  if (user.role !== 'admin') {
    throw new ForbiddenException('Usuário sem acesso aos dados financeiros.');
  }
  if (!user.twoFactorEnabled) {
    throw new ForbiddenException('Configure a autenticação multifator.');
  }
}
