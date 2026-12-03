# Plano técnico — Feature 001

> Escrito a partir de `spec.md` (aprovada em 2026-12-01). Pressupõe o esqueleto do prompt P3 pronto (monorepo, docker compose, Drizzle configurado, CI verde).

## Resumo da abordagem

Primeiro o isolamento no banco, depois a aplicação. Um script de bootstrap cria os papéis Postgres (`migrator` dono das tabelas, `app_user` sem `BYPASSRLS`, `platform_admin` restrito a `tenants`). A migração cria as tabelas de identidade, os enums e `domain_events`, com RLS forçado, FKs compostas com `tenant_id` e trigger append-only. `packages/db` expõe `withTenant(tenantId, fn)`, que abre transação e roda `set_config('app.tenant_id', $1, true)`; é a única forma de acessar dados de negócio. Também expõe `appendEvent(tx, event)`. `packages/domain` define permissões, papéis base e a regra de permissões efetivas, sem I/O. Na API (NestJS), o módulo `identity` traz guards de autenticação (sessão do console via `IdentityProvider` ou token de plataforma) e o `PermissionGuard`, que lê `x-permission` com escopo de projeto. A identidade fica atrás de `IdentityProvider` em `packages/integrations/identity`, com adapter WorkOS e adapter fake para testes. No console (Next.js), login AuthKit, layout com menu filtrado por permissão, página "sem tenant" e a tela Usuários e papéis com a seção Configurações da pipeline.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Banco (migração) | Script de bootstrap dos papéis. Migração `0001_identity`: enums `role_key`, `actor_type`, `issue_state`; tabelas `tenants`, `users`, `roles`, `role_assignments`, `invitations`, `domain_events` e `projects` (só o schema do modelo de dados, sem API; as rotas são da 003); RLS + `FORCE` + policy `tenant_isolation` (em `tenants`, policy `id = app.tenant_id`); FKs compostas; índice único parcial de convites; trigger `domain_events_append_only`; `REVOKE UPDATE, DELETE ON domain_events FROM app_user`; funções `SECURITY DEFINER` `resolve_tenant_by_workos_org(text)` e `find_user_for_login(uuid, text)`; grants do `platform_admin` só em `tenants` | `packages/db/bootstrap/roles.sql`, `packages/db/src/schema/identity.ts`, `packages/db/src/schema/events.ts`, `packages/db/migrations/0001_identity.sql`, `packages/db/src/client.ts` (`withTenant`, `withPlatform`), `packages/db/src/events.ts` (`appendEvent`) |
| Contrato (OpenAPI) | Adicionar o security scheme `platformToken` e aplicá-lo às rotas `/platform/*`; documentar 410 `INVITATION_EXPIRED`; nenhum outro endpoint novo | `contracts/openapi.yaml` |
| Domínio | `Permission`, `RoleKey`, matriz dos papéis base (PRD §2), `resolveEffectivePermissions(assignments)`, `can(permissions, permission, projectId?)`, regra do último Tenant Admin, validação de slug, expiração de convite (7 dias), tipos de `DomainEvent` | `packages/domain/src/identity/*.ts`, `packages/domain/src/events/*.ts` |
| Integrações | Interface `IdentityProvider` (`createOrganization`, `deleteOrganization`, `sendInvitation`, `revokeInvitation`, `verifySession`, `getUser`) + adapter WorkOS + adapter fake (só com `NODE_ENV=test`) | `packages/integrations/src/identity/{identity-provider.ts,workos.ts,fake.ts}` |
| Contratos (Zod) | Schemas de `Tenant`, `TenantCreateInput`, `TenantSettingsInput`, `Me`, `User`, `Role`, `RoleAssignment(Input)`, `Invitation(Input)`, `Error` | `packages/contracts/src/identity.ts` |
| Backend | Módulo `identity`: `AuthGuard` (sessão via `IdentityProvider` → tenant pela organização → `User`), `PlatformTokenGuard`, `PermissionGuard` + decorator `@RequirePermission(permission, { projectParam? })`, filtro de erros no formato `Error`; controllers `me`, `tenant`, `roles`, `users`, `role-assignments`, `invitations`, `platform/tenants`; serviços `TenantProvisioningService` (cria a organização → tenant + papéis base em transação → convite; compensa apagando a organização se o banco falhar), `InvitationService`, `UserService` (desativar revoga tokens de CLI quando a 007 existir: deixar o gancho `onUserDeactivated`) | `apps/api/src/identity/**`, `apps/api/src/common/{errors,guards}/**` |
| Script | `pnpm platform:create-tenant --name --slug --admin`, que chama `POST /platform/tenants` com `PLATFORM_ADMIN_TOKEN` | `scripts/platform/create-tenant.ts`, `package.json` (script) |
| Frontend | AuthKit (middleware + callback); `AppShell` com menu por permissão (de `GET /me`); página "sem tenant"; tela **Usuários e papéis** (tabela, diálogo de convite com papel e projeto opcional, atribuir/remover papel, desativar/reativar, revogar convite, campo Conta do Jira); seção **Configurações da pipeline** (limite 1–10, quem decide escopo); textos exatos da spec; tema shadcn/ui gerado de `design/tokens.json` (claro/escuro) | `apps/web/src/app/(auth)/**`, `apps/web/src/app/(console)/usuarios/**`, `apps/web/src/components/app-shell/**`, `apps/web/src/lib/api.ts`, `apps/web/tailwind.config.ts`, `design/telas/usuarios-e-papeis.html` |
| Infra / configuração | Variáveis `IDENTITY_PROVIDER`, `PLATFORM_ADMIN_TOKEN`, `WORKOS_*` (já no `.env.example`); `pnpm db:bootstrap` no docker compose (init do Postgres) e no CI | `docker-compose.yml`, `.github/workflows/ci.yml` |

Fora desta feature: a API e a tela de projetos (003). A tabela `projects` nasce aqui para que `role_assignments.project_id` tenha FK desde o início e os cenários com papel restrito a projeto sejam testáveis (projetos criados por seed nos testes).

## Dependências novas

- `@workos-inc/node` (API): SDK oficial do WorkOS para organizações, convites e verificação de sessão (ADR-0005).
- `@workos-inc/authkit-nextjs` (web): login AuthKit no Next.js (ADR-0005).
- `uuidv7`: ids v7 gerados na aplicação (Postgres 16 não tem `uuidv7()` nativo).
- Componentes shadcn/ui (copiados para o repositório, não são dependência de runtime) + `lucide-react` (ícones, design/README).
- `jose` (integrations): verificar o JWT de sessão do AuthKit pelo JWKS do WorkOS (já é dependência do SDK; explícita para o import).
- `clsx`, `tailwind-merge`, `class-variance-authority` (web): utilitários que os componentes copiados do shadcn/ui importam. `server-only` (web): impede importar código de sessão no cliente.
- Desenvolvimento: `yaml` + `tsx` (contracts: validação do contrato e teste de paridade), `playwright-bdd` (raiz: `.feature` → Playwright, previsto na constituição), `postgres` e os pacotes do workspace na raiz (steps de aceite que conferem o banco), `tsx` na raiz (script `platform:create-tenant`).

## Estratégia de testes

- **Aceite / e2e:** `tests/acceptance/RF-001-isolamento-multi-tenant.feature` (já existe) + criar `RF-002-autenticacao-console.feature`, `RF-003-usuarios-convites-papeis.feature` e `RF-026-gestao-de-tenants.feature` com todos os cenários da spec. UI via Playwright com `IDENTITY_PROVIDER=fake`; API via fixtures de request.
- **Integração (Vitest + Postgres real do docker/CI):**
  - isolamento: para cada tabela, `app_user` com tenant A não lê, não altera e não insere linhas do tenant B; sem `app.tenant_id`, zero linhas;
  - FK composta impede `role_assignments` apontando para usuário de outro tenant;
  - `domain_events`: `UPDATE`/`DELETE` falham como `app_user` (grant e trigger);
  - `platform_admin` não lê `users`;
  - provisionamento: falha no banco → organização apagada (fake verifica a compensação);
  - convites: duplicado pendente → 409; expirado → 410.
- **Unitários (`packages/domain`):** matriz de permissões dos 5 papéis; permissões efetivas com e sem projeto; `can()` com escopo; regra do último Tenant Admin; slug; expiração de 7 dias; limite de iterações 1–10.
- **Contrato:** teste que compara os schemas Zod de `packages/contracts` com `contracts/openapi.yaml` para as rotas desta feature.

## Riscos e decisões

- **RLS e pool de conexões:** `set_config(..., true)` vale só para a transação. Toda consulta precisa estar dentro de `withTenant`, e uma regra de lint (ou um teste) proíbe importar o cliente Drizzle fora de `packages/db`. Risco de vazamento se alguém usar a conexão sem transação: mitigado pelo `FORCE ROW LEVEL SECURITY` + `app.tenant_id` ausente → zero linhas.
- **Login antes do tenant:** resolver tenant e usuário exige ler antes de definir `app.tenant_id`; feito só pelas funções `SECURITY DEFINER`, que devolvem o mínimo.
- **Atomicidade WorkOS ↔ banco:** a organização é criada antes; se o banco falhar, a organização é apagada (compensação) e o erro é registrado.
- **Token de plataforma estático:** aceito no MVP (Q12); rotação manual no Secrets Manager.
- **Adapter fake de identidade:** só carrega com `NODE_ENV=test` e `IDENTITY_PROVIDER=fake`; a API falha ao subir se `IDENTITY_PROVIDER=fake` em outro `NODE_ENV`.
- **Bootstrap de papéis no RDS:** precisa do usuário master; roda uma vez por ambiente (documentado no infra/README) e não entra nas migrações (não há senhas em migração).
- **Tabela `projects` antecipada:** só o schema; a 003 adiciona API, tela e `repositories`.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas
- [x] Contrato atualizado antes do código (T01)
- [x] Testes de aceite antes da implementação (Fase A)
- [x] Sem segredos no código; variáveis novas no `.env.example`
