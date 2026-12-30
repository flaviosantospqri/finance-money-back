# Acesso por senha e MFA

Esta etapa usa Better Auth no Render e as tabelas de identidade no Neon. O cadastro público e os endpoints HTTP de administração estão desativados. O primeiro administrador é criado por CLI com senha digitada no terminal. Não há envio de e-mail, recuperação de senha por e-mail ou convite nesta etapa.

## Configuração de homologação

1. Crie um banco de homologação separado. Revise e aplique `001-user-auth.sql` nesse banco. O script não participa das migrações automáticas executadas no boot da API.
2. Configure `DATABASE_URL`, `BETTER_AUTH_SECRET` (32 caracteres aleatórios ou mais), `BETTER_AUTH_URL` (origem do frontend) e `FRONTEND_ORIGIN` no Render de homologação. Na máquina local, use `BETTER_AUTH_URL=http://localhost:5173`.
3. Crie o primeiro usuário no banco de homologação com `pnpm dlx auth@1.7.32 create-admin --config src/auth/auth.ts --email administrativo@fllatech.com.br --name "Administrativo" --role admin --no-email-verified`. O comando solicita a senha sem gravá-la no repositório.
4. Faça login. Na primeira sessão, a interface exigirá a configuração de TOTP e exibirá os códigos de recuperação. Guarde os códigos fora do sistema.
5. Teste uma rota financeira sem sessão (401), com usuário comum (403), com administrador sem MFA (403) e com administrador após MFA (200).
6. Execute `pnpm dlx auth@1.7.32 check schema --config src/auth/auth.ts` contra homologação após a migração, antes de testar o login.

Não execute o script no Neon de produção nem publique os novos builds sem aprovação explícita. A versão nova da API exige autenticação antes de atender as rotas financeiras.

## Limites desta etapa

- O banco financeiro atual ainda é único. Até implementar ambientes e isolamento, somente o administrador provisionado pode consultar os dados financeiros.
- Sem integração de e-mail, a recuperação de acesso exige intervenção administrativa. Não há fluxo de redefinição por e-mail.
- A proteção da interface depende do endpoint de sessão; a proteção efetiva dos dados está no guard global da API.
- A origem da API é encaminhada pela Vercel em `/api`, para que o cookie de sessão seja de primeira parte. A configuração de produção do frontend deve manter `VITE_API_BASE_URL=/api`.

## Validação local sem Docker

Em 29/12/2026, a migração de identidade e a verificação de schema do Better Auth passaram em um PostgreSQL local descartável. O teste HTTP `node test/auth-flow.integration.mjs` passou com login por senha, ativação e desafio TOTP, código de recuperação, logout, bloqueio sem sessão, cadastro público fechado e acesso a contas, categorias, previsões, investimentos, Livro Caixa e opções de relatórios após MFA. A API compilou e o teste de política passou (5 casos). O frontend compilou e o lint dos arquivos de autenticação e integração passou. O proxy Vite `/api` foi verificado por HTTP.

Ainda é necessária homologação com um banco Neon isolado e com o encaminhamento Vercel/Render real antes de qualquer ativação em produção. Não há branch Neon de homologação configurada. Os testes locais não demonstram ausência de impacto em todos os fluxos reais nem validam os cabeçalhos de IP do proxy Render usados pelo limitador de requisições. O lint completo do frontend contém erros preexistentes fora dos arquivos desta etapa; a suíte completa da API tem uma falha preexistente em `test/repasses-rebalance.spec.ts`.

## Zoho Mail por HTTPS

O serviço envia pelo REST API do Zoho, adequado ao Render Free, que bloqueia SMTP. Configure no Render `EMAIL_NOTIFICATIONS_ENABLED=true`, `EMAIL_FROM_NAME`, `EMAIL_FROM`, `ZOHO_MAIL_ACCOUNT_ID`, `ZOHO_OAUTH_CLIENT_ID`, `ZOHO_OAUTH_CLIENT_SECRET` e `ZOHO_OAUTH_REFRESH_TOKEN`. Para outra região Zoho, ajuste `ZOHO_ACCOUNTS_URL` para o servidor Accounts do data center. O refresh token precisa do escopo `ZohoMail.messages.CREATE`. Tokens e respostas do provedor nunca são escritos nos logs.

O primeiro acesso usa o fluxo de redefinição de senha: informe o e-mail na tela de login, abra o link enviado, defina senha e depois configure MFA. Comunicados podem ser enviados pelo endpoint autenticado `POST /notifications/communications` com JSON `{ "recipients": ["pessoa@exemplo.com"], "subject": "Assunto", "message": "Texto" }`; a sessão precisa ser de administrador com MFA. O endpoint aceita até 50 destinatários por chamada.
