# Tarefas — Feature 001

> Gerado a partir de `plan.md`. Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo.
> Pré-requisito: esqueleto do prompt P3 pronto e CI verde.

## Fase A — Contratos e testes

- [ ] T01 Atualizar `contracts/openapi.yaml`: security scheme `platformToken` aplicado a `/platform/*`; resposta 410 `INVITATION_EXPIRED` documentada — **verificação:** o YAML é válido e todas as `$ref` resolvem (script de validação do contrato)
- [ ] T02 [P] Schemas Zod de identidade em `packages/contracts/src/identity.ts` + teste de paridade com o OpenAPI — **verificação:** teste de paridade passa
- [ ] T03 [P] Escrever `packages/db/bootstrap/roles.sql` (idempotente) e o comando `pnpm db:bootstrap` — **verificação:** rodar duas vezes seguidas no Postgres local sem erro; `app_user` sem `BYPASSRLS`
- [ ] T04 Escrever o schema Drizzle e a migração `0001_identity` (enums, 7 tabelas incluindo `projects`, RLS forçado, policies, FKs compostas, índices, trigger append-only, revokes, funções `SECURITY DEFINER`, grants do `platform_admin`) — **verificação:** `pnpm db:migrate` aplica e reverte (down) sem erro
- [ ] T05 Escrever os testes de integração de isolamento (falhando antes de T04, passando depois): leitura/escrita cruzada por tabela, zero linhas sem tenant, FK composta, append-only, `platform_admin` sem acesso a `users` — **verificação:** `pnpm test --filter db` verde
- [ ] T06 [P] Escrever os `.feature` RF-002, RF-003 e RF-026 em `tests/acceptance/` a partir da spec (todos os cenários) e os steps pendentes — **verificação:** `pnpm test:e2e` lista os cenários como falhando/pending

## Fase B — Backend

- [ ] T07 [P] `packages/domain/identity`: `Permission`, `RoleKey`, matriz dos papéis base, `resolveEffectivePermissions`, `can`, regra do último admin, slug, expiração de convite, limite de iterações — **verificação:** testes unitários do domínio passam
- [ ] T08 `packages/db`: `withTenant`, `withPlatform`, `appendEvent` + regra de lint que proíbe importar o Drizzle fora de `packages/db` — **verificação:** testes de integração de `withTenant` (tenant certo, rollback em erro) e lint acusando import proibido num arquivo de exemplo
- [ ] T09 [P] `IdentityProvider` + adapter fake (com trava de `NODE_ENV`) + adapter WorkOS — **verificação:** testes de contrato da interface rodando contra o fake; teste que a API recusa subir com `IDENTITY_PROVIDER=fake` fora de `test`
- [ ] T10 API: filtro de erros no formato `Error`, `AuthGuard`, `PlatformTokenGuard`, `PermissionGuard` + `@RequirePermission` — **verificação:** testes de integração de 401/403/404 (inclusive recurso de outro tenant → 404)
- [ ] T11 API: `GET /me`, `GET|PATCH /tenant` (configurações da pipeline, evento `tenant.settings_updated`), `GET /roles` — **verificação:** cenários "Login no console", "Autenticado sem tenant", "Configurações da pipeline" e "Limite de iterações inválido" passam na camada de API
- [ ] T12 API: `GET /users`, `PATCH /users/{id}` (status, conta Jira; gancho `onUserDeactivated`), `POST /users/{id}/role-assignments`, `DELETE /role-assignments/{id}` com regra do último admin e eventos — **verificação:** cenários "Último Tenant Admin", "Sem permissão para gerenciar usuários", "Admin informa a conta do Jira" passam
- [ ] T13 API: `GET|POST /invitations`, `DELETE /invitations/{id}`, aceitação no primeiro login (cria `User` + atribuições a partir do convite), expiração de 7 dias — **verificação:** cenários de convite (com papel restrito a projeto criado por seed, e-mail inválido, duplicado, expirado) passam
- [ ] T14 API: `GET|POST /platform/tenants`, `PATCH /platform/tenants/{id}` com `TenantProvisioningService` (compensação) — **verificação:** cenários "Platform Admin cria tenant", "Platform Admin não lê dados de negócio", "Slug em uso" e o teste de compensação passam
- [ ] T15 [P] Script `pnpm platform:create-tenant` — **verificação:** cenário "Script de plataforma sem token" e criação feliz contra a API local

## Fase C — Frontend

- [ ] T16 Mockup `design/telas/usuarios-e-papeis.html` (lista, diálogo de convite, configurações da pipeline, estados vazios e de erro) com os textos da spec, nos temas claro e escuro — **verificação:** aprovação do Luigi antes da T18
- [ ] T17 Tema shadcn/ui a partir de `design/tokens.json` (claro/escuro), `AppShell` com menu por permissão, login AuthKit e página "sem tenant" — **verificação:** e2e "Login no console", "Autenticado sem tenant" e "menu Usuários e papéis não aparece para Tech Lead"
- [ ] T18 Tela Usuários e papéis + Configurações da pipeline conforme o mockup aprovado — **verificação:** e2e de convite, atribuição, desativação, revogação, conta Jira e configurações passam; checagem de acessibilidade (axe) sem violações sérias

## Fase D — Fechamento

- [ ] T19 Todos os testes de aceite da feature passando (RF-001, RF-002, RF-003, RF-026)
- [ ] T20 Lint, typecheck e CI verdes
- [ ] T21 Atualizar `spec.md` se algo mudou; status → concluída
- [ ] T22 Adicionar armadilhas novas ao `AGENTS.md`, se houver; rodar a skill `verificacao`

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-01 — A seed do mapeamento de status padrão foi movida para a feature 002 (dona da tabela `status_mappings`); spec atualizada.
- 2026-12-01 — A tabela `projects` (só schema) é criada nesta feature para a FK de `role_assignments.project_id`; API e tela continuam na 003.
