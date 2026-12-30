# Tenancy foundation and isolation

## Current model and bootstrap

The API uses NestJS, PostgreSQL through `pg`, Better Auth for identity/session/MFA, and a global `FinancialAccessGuard`. Before this change, the financial schema had no tenant ownership. Reports and comparisons are queried from the API and their saved snapshots are held in browser local storage. The backend has no tenant-aware file store, cache, webhook processor, or scheduled financial job.

Migration `021-tenancy-foundation` creates the initial `Fllatech Finance` tenant and tenant roles/memberships. The bootstrap administrator is explicitly `administrativo@fllatech.com.br`, based on the owner's earlier selection in this project. The migration aborts if that account is absent or banned. It does not derive tenant rights from Better Auth's platform role: the selected account gets `tenant_admin`; every other existing user gets `tenant_user`, and banned users receive a revoked membership. The existing platform role remains unchanged.

All pre-tenancy financial rows were moved to the one legacy tenant while preserving primary IDs and parent/child links. Before migration, the connected Neon database had no tenant table, two user identities, 11 financial accounts, and 644 non-deleted cash-book entries. The previous application was a single shared financial workspace and did not store row-level user ownership. The migration assigns these legacy records to the selected `Fllatech Finance` tenant; it does not establish which person created every historical record.

Production migrations `021-tenancy-foundation` and `022-platform-backoffice` were applied after the read-only review and verified in `schema_migrations`. The database contains one active bootstrap tenant. A post-migration check found zero rows with a null `tenant_id` across all 25 tables that expose that column. The existing duplicate category name `Repasses` is valid because the records belong to different financial destinations; tenant uniqueness therefore includes `destination_id` and preserves the pre-tenancy destination-scoped rule.

## Tenant context and authorization

The browser sends `X-Tenant-Id` on same-origin `/api/*` requests from the tenant selected after authentication. `GET /tenants/mine` is available only after the authenticated session is checked and lists active memberships. A single active tenant is selected automatically. If there are multiple active tenants, the user must choose one after each login before the app loads. There is no silent tenant fallback.

For each protected request, the global guard validates the authenticated identity, MFA, UUID syntax, active membership, and active tenant status. It then stores the validated ID in request-local `AsyncLocalStorage`. The guard resolves effective permissions from the selected tenant's role on every request and denies missing mappings or grants. Better Auth platform roles do not grant finance access. Tenant administrators do not gain platform administration.

`DatabaseService.query()` and `transaction()` set transaction-local `app.tenant_id`; PostgreSQL RLS filters tenant-owned financial tables and checks writes. Composite foreign keys prevent relationships from pointing at another tenant's resources. RLS is additional defense; invitation token flows and identity tables use explicit tenant predicates where public token resolution has to happen before a tenant context exists.

## Protected entities

| Entity/table | Protection |
| --- | --- |
| `financial_accounts` | `tenant_id`, RLS, tenant-scoped name uniqueness, composite references |
| `financial_categories` (including parent/subcategory and destination links) | `tenant_id`, RLS, tenant-scoped name uniqueness, composite references |
| `cash_book_transfers` | `tenant_id`, RLS, tenant-scoped account/application references |
| `cash_book_entries` | `tenant_id`, RLS, tenant-scoped account/category/transfer references |
| `cash_book_entry_order` | `tenant_id`, RLS, tenant-scoped entry/account references |
| `financial_forecast_series`, `financial_forecasts` | `tenant_id`, RLS, tenant-scoped series/category/account/destination/group references |
| `forecast_destinations`, `forecast_distributions`, `forecast_groups` | `tenant_id`, RLS, tenant-scoped name uniqueness and references |
| `forecast_reconciliations`, `financial_repasses` | `tenant_id`, RLS, tenant-scoped references |
| `investment_applications`, `investment_transactions` | `tenant_id`, RLS, tenant-scoped account/application/transfer references |
| `financial_closings`, `financial_closing_versions`, `financial_closing_audit` | `tenant_id`, RLS, tenant-scoped version/audit references |
| `tenant_memberships`, `tenant_roles`, `tenant_role_permissions` | Tenant key in queries and composite role FK; membership carries its own display name; all exposed routes require validated membership and tenant permission |
| `user_invitations` | Tenant key, composite role FK, tenant/user uniqueness and explicit tenant filters; public token endpoints resolve a token before setting the context |
| `user_invitation_delivery_attempts` | Tenant key and tenant-scoped rate-limit queries |
| `user_email_change_requests` | Tenant key and explicit tenant filters; RLS is not enabled because the public confirmation flow must resolve its opaque token first |
| Report/comparison snapshots in browser storage | Keys include the active tenant ID. Legacy local snapshots migrate only to the original bootstrap tenant ID. |

Better Auth `user`, `session`, credentials, and MFA records remain identity-global by design; they are not copied into tenant-specific identities. A tenant administrator's email change is blocked when the target identity has more than one membership, because the login email is global and a single tenant must not silently change another tenant's identity. Existing global RBAC tables remain as legacy platform/catalog data, while effective tenant grants are read from `tenant_roles` and `tenant_role_permissions`.

## API surface

Every API request is covered by the global guard. Routes below receive tenant validation and a concrete permission mapping unless called out as token bootstrap:

- `GET /tenants/mine` — authenticated membership discovery (no tenant header because it establishes the selection).
- `GET /access/me` — current tenant's effective permission IDs.
- `/cash-book` — reads/aggregates, create, update/order, and delete mapped to `cashbook.view/create/edit/delete`.
- `/financial-accounts` and `/financial-categories` — CRUD mapped to their view/create/edit permissions.
- `/financial-forecasts` — reads, creation, edits/reconciliation, deletion, and close/retain actions mapped by operation.
- `/financial-repasses` and `/transfers` — reads and CRUD mapped by operation.
- `/investments` and `/investment-evolution` — investment CRUD and read-only evolution mapped by operation.
- `/financial-closings` — read, close, reopen, and delete mapped by operation.
- `/reports` — options/query/export-data access mapped to report view/generate; report output is generated client-side from tenant-filtered query results.
- `/users`, `/rbac`, `/notifications/communications` — tenant membership/role management and send authorization, with existing administrator MFA checks retained for user management.
- `GET /users/invitations/validate`, `POST /users/invitations/accept`, and `POST /users/email-change/verify` are public token-based bootstrap routes. Invitation tokens are hashed and time-limited. Acceptance resolves the invitation's tenant before tenant-scoped updates. Email confirmation resolves an opaque token and then applies tenant predicates to the request/invitation records; the user identity and sessions remain global.

Unknown API paths are denied by default because an absent permission mapping is rejected. Membership deactivation/revocation does not delete finance data. Tenant status is checked for every protected request.

## Other execution contexts

There are no financial background jobs, distributed caches, webhooks, or server-side file/document storage in the current API. Reports and comparisons are snapshots in browser local storage, now tenant-keyed. Other persisted finance filters and selections use the same tenant-prefixed storage key; the theme remains a user/browser preference. Exports use query responses protected by the same API guard. If jobs, caches, or file storage are introduced, each must accept a validated tenant ID and use tenant-prefixed keys/paths before it is enabled.

## Migration and rollback

`021-tenancy-foundation` is registered in the API's existing startup migration sequence and is executed inside the migration transaction/advisory lock. It creates the tenant/role/membership/audit tables, populates the bootstrap tenant, adds tenant IDs and defaults, rebuilds tenant-scoped uniqueness, adds composite tenant FKs, and enables/forces RLS. A failure rolls back the migration transaction and does not record version `021-tenancy-foundation`.

No down migration is supplied. After tenant-owned rows have been created, dropping tenant columns or constraints would discard isolation and cannot safely be automatic. Before the first production rollout, take a Neon backup/branch, verify the legacy dataset, run the migration on that isolated copy, validate row counts/relationships/RLS behavior, and keep the previous application release available. A rollback after migration should restore the pre-migration database backup together with the prior API release; do not run a schema-only down script against live tenant data.

## Validation status and known limits

- API TypeScript/Nest build: passed.
- API Oxlint: passed.
- Request-local tenant context unit tests: passed (no ambient fallback and concurrent request isolation).
- Frontend TypeScript/Vite build: passed; Vite reported its existing large bundle warning.
- Targeted frontend ESLint: passed.
- API unit suite: one unrelated `repasses-rebalance` test fails in `financial-forecasts.service.ts`; it is outside this tenancy change. The financial access policy test was updated to reflect the new separation: authentication/MFA is checked there and tenant permissions are checked by the guard.
- No isolated Neon database was available. Cross-tenant RLS and invitation flows have not been exercised against a separate test tenant.
- Historical records have no per-user ownership column. Their creator cannot be recovered from the existing schema; the migration preserves them under the one legacy tenant selected for the former shared workspace.
