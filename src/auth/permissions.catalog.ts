export type PermissionDefinition = {
  id: string;
  module: string;
  moduleLabel: string;
  action: string;
  label: string;
  description: string;
  sensitive?: boolean;
};

const definitions: PermissionDefinition[] = [
  ['dashboard.view', 'dashboard', 'Visão geral', 'view', 'Visualizar', 'Acessar a visão geral.'],
  ['cashbook.view', 'cashbook', 'Livro Caixa', 'view', 'Visualizar', 'Consultar lançamentos e resumos.'],
  ['cashbook.create', 'cashbook', 'Livro Caixa', 'create', 'Criar', 'Criar lançamentos.'],
  ['cashbook.edit', 'cashbook', 'Livro Caixa', 'edit', 'Editar', 'Editar lançamentos e sua ordem.'],
  ['cashbook.delete', 'cashbook', 'Livro Caixa', 'delete', 'Excluir', 'Excluir lançamentos.'],
  ['categories.view', 'categories', 'Categorias', 'view', 'Visualizar', 'Consultar categorias financeiras.'],
  ['categories.create', 'categories', 'Categorias', 'create', 'Criar', 'Criar categorias.'],
  ['categories.edit', 'categories', 'Categorias', 'edit', 'Editar', 'Editar categorias existentes.'],
  ['accounts.view', 'accounts', 'Contas financeiras', 'view', 'Visualizar', 'Consultar contas financeiras.'],
  ['accounts.create', 'accounts', 'Contas financeiras', 'create', 'Criar', 'Criar contas financeiras.'],
  ['accounts.edit', 'accounts', 'Contas financeiras', 'edit', 'Editar', 'Editar contas financeiras.'],
  ['forecasts.view', 'forecasts', 'Previsões', 'view', 'Visualizar', 'Consultar previsões e distribuições.'],
  ['forecasts.create', 'forecasts', 'Previsões', 'create', 'Criar', 'Criar previsões e grupos.'],
  ['forecasts.edit', 'forecasts', 'Previsões', 'edit', 'Editar', 'Editar, reconciliar e distribuir previsões.'],
  ['forecasts.delete', 'forecasts', 'Previsões', 'delete', 'Excluir', 'Excluir previsões e grupos.'],
  ['forecasts.close', 'forecasts', 'Previsões', 'close', 'Encerrar', 'Encerrar ou reter previsões.'],
  ['repasses.view', 'repasses', 'Distribuição', 'view', 'Visualizar', 'Consultar distribuições e repasses.'],
  ['repasses.create', 'repasses', 'Distribuição', 'create', 'Criar', 'Criar repasses.'],
  ['repasses.edit', 'repasses', 'Distribuição', 'edit', 'Editar', 'Editar repasses.'],
  ['repasses.delete', 'repasses', 'Distribuição', 'delete', 'Excluir', 'Excluir repasses.'],
  ['transfers.view', 'transfers', 'Transferências', 'view', 'Visualizar', 'Consultar transferências.'],
  ['transfers.create', 'transfers', 'Transferências', 'create', 'Criar', 'Criar transferências.'],
  ['transfers.edit', 'transfers', 'Transferências', 'edit', 'Editar', 'Editar transferências.'],
  ['transfers.delete', 'transfers', 'Transferências', 'delete', 'Excluir', 'Excluir transferências.'],
  ['investments.view', 'investments', 'Investimentos', 'view', 'Visualizar', 'Consultar investimentos e movimentações.'],
  ['investments.create', 'investments', 'Investimentos', 'create', 'Criar', 'Registrar investimentos e movimentações.'],
  ['investments.edit', 'investments', 'Investimentos', 'edit', 'Editar', 'Editar investimentos e movimentações.'],
  ['investments.delete', 'investments', 'Investimentos', 'delete', 'Excluir', 'Excluir investimentos e movimentações.'],
  ['evolution.view', 'evolution', 'Evolução', 'view', 'Visualizar', 'Consultar evolução patrimonial.'],
  ['closings.view', 'closings', 'Fechamento financeiro', 'view', 'Visualizar', 'Consultar competências e fechamentos.'],
  ['closings.close', 'closings', 'Fechamento financeiro', 'close', 'Fechar', 'Fechar competências.'],
  ['closings.reopen', 'closings', 'Fechamento financeiro', 'reopen', 'Reabrir', 'Reabrir competências.'],
  ['closings.delete', 'closings', 'Fechamento financeiro', 'delete', 'Excluir', 'Excluir fechamentos.'],
  ['reports.view', 'reports', 'Relatórios', 'view', 'Visualizar', 'Consultar opções de relatórios.'],
  ['reports.generate', 'reports', 'Relatórios', 'generate', 'Gerar', 'Consultar dados para gerar relatórios e comparações.'],
  ['users.view', 'users', 'Usuários', 'view', 'Visualizar', 'Consultar usuários do sistema.'],
  ['users.manage', 'users', 'Usuários', 'manage', 'Gerenciar', 'Convidar e administrar usuários, perfis e status.', true],
  ['rbac.view', 'rbac', 'Perfis e permissões', 'view', 'Visualizar', 'Consultar perfis e permissões.', true],
  ['rbac.manage', 'rbac', 'Perfis e permissões', 'manage', 'Gerenciar', 'Criar e editar perfis e permissões.', true],
  ['communications.send', 'communications', 'Comunicados', 'send', 'Enviar', 'Enviar comunicados por e-mail.', true],
].map(([id, module, moduleLabel, action, label, description, sensitive]) => ({
  id: String(id), module: String(module), moduleLabel: String(moduleLabel),
  action: String(action), label: String(label), description: String(description),
  ...(sensitive ? { sensitive: true } : {}),
}));

export const permissionCatalog = definitions;
export const allPermissionIds = definitions.map((permission) => permission.id);

/** A missing mapping is deliberately denied by the global guard. */
export function permissionForRequest(method: string, rawPath: string): string | null {
  const path = rawPath.replace(/^\/api\/?/, '/').replace(/\/$/, '') || '/';
  const verb = method.toUpperCase();
  if (path === '/users') return verb === 'GET' ? 'users.view' : 'users.manage';
  if (path === '/users/roles') return 'users.manage';
  if (path.startsWith('/users/')) return 'users.manage';
  if (path.startsWith('/rbac/')) return path === '/rbac/permissions' || (verb === 'GET' && path === '/rbac/roles') ? 'rbac.view' : 'rbac.manage';
  if (path === '/notifications/communications') return 'communications.send';
  if (path.startsWith('/cash-book')) return verb === 'GET' ? 'cashbook.view' : verb === 'POST' ? 'cashbook.create' : verb === 'DELETE' ? 'cashbook.delete' : 'cashbook.edit';
  if (path.startsWith('/financial-categories')) return verb === 'GET' ? 'categories.view' : verb === 'POST' ? 'categories.create' : 'categories.edit';
  if (path.startsWith('/financial-accounts')) return verb === 'GET' ? 'accounts.view' : verb === 'POST' ? 'accounts.create' : 'accounts.edit';
  if (path.startsWith('/financial-forecasts')) {
    if (verb === 'GET') return 'forecasts.view';
    if (/\/(close|retain|unretain)(\/|$)/.test(path)) return 'forecasts.close';
    if (verb === 'DELETE') return 'forecasts.delete';
    if (verb === 'POST') return /\/reconcile\//.test(path) ? 'forecasts.edit' : 'forecasts.create';
    return 'forecasts.edit';
  }
  if (path.startsWith('/financial-repasses')) return verb === 'GET' ? 'repasses.view' : verb === 'POST' ? 'repasses.create' : verb === 'DELETE' ? 'repasses.delete' : 'repasses.edit';
  if (path.startsWith('/transfers')) return verb === 'GET' ? 'transfers.view' : verb === 'POST' ? 'transfers.create' : verb === 'DELETE' ? 'transfers.delete' : 'transfers.edit';
  if (path.startsWith('/investments')) return verb === 'GET' ? 'investments.view' : verb === 'POST' ? 'investments.create' : verb === 'DELETE' ? 'investments.delete' : 'investments.edit';
  if (path.startsWith('/investment-evolution')) return 'evolution.view';
  if (path.startsWith('/financial-closings')) return verb === 'GET' ? 'closings.view' : path.endsWith('/reopen') ? 'closings.reopen' : verb === 'DELETE' ? 'closings.delete' : 'closings.close';
  if (path.startsWith('/reports')) return verb === 'GET' ? 'reports.view' : 'reports.generate';
  if (path === '/') return 'dashboard.view';
  return null;
}
