# Tarefas — Feature 001

> Gerado a partir de `plan.md`. Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo.
> Pré-requisito: esqueleto do prompt P3 pronto e CI verde.

## Fase A — Contratos e testes

- [x] T01 Atualizar `contracts/openapi.yaml`: security scheme `platformToken` aplicado a `/platform/*`; resposta 410 `INVITATION_EXPIRED` documentada — **verificação:** o YAML é válido e todas as `$ref` resolvem (script de validação do contrato)
- [x] T02 [P] Schemas Zod de identidade em `packages/contracts/src/identity.ts` + teste de paridade com o OpenAPI — **verificação:** teste de paridade passa
- [x] T03 [P] Escrever `packages/db/bootstrap/roles.sql` (idempotente) e o comando `pnpm db:bootstrap` — **verificação:** rodar duas vezes seguidas no Postgres local sem erro; `app_user` sem `BYPASSRLS`
- [x] T04 Escrever o schema Drizzle e a migração `0001_identity` (enums, 7 tabelas incluindo `projects`, RLS forçado, policies, FKs compostas, índices, trigger append-only, revokes, funções `SECURITY DEFINER`, grants do `platform_admin`) — **verificação:** `pnpm db:migrate` aplica e reverte (down) sem erro
- [x] T05 Escrever os testes de integração de isolamento (falhando antes de T04, passando depois): leitura/escrita cruzada por tabela, zero linhas sem tenant, FK composta, append-only, `platform_admin` sem acesso a `users` — **verificação:** `pnpm test --filter db` verde
- [x] T06 [P] Escrever os `.feature` RF-002, RF-003 e RF-026 em `tests/acceptance/` a partir da spec (todos os cenários) e os steps pendentes — **verificação:** `pnpm test:e2e` lista os cenários como falhando/pending

## Fase B — Backend

- [x] T07 [P] `packages/domain/identity`: `Permission`, `RoleKey`, matriz dos papéis base, `resolveEffectivePermissions`, `can`, regra do último admin, slug, expiração de convite, limite de iterações — **verificação:** testes unitários do domínio passam
- [x] T08 `packages/db`: `withTenant`, `withPlatform`, `appendEvent` + regra de lint que proíbe importar o Drizzle fora de `packages/db` — **verificação:** testes de integração de `withTenant` (tenant certo, rollback em erro) e lint acusando import proibido num arquivo de exemplo
- [x] T09 [P] `IdentityProvider` + adapter fake (com trava de `NODE_ENV`) + adapter WorkOS — **verificação:** testes de contrato da interface rodando contra o fake; teste que a API recusa subir com `IDENTITY_PROVIDER=fake` fora de `test`
- [x] T10 API: filtro de erros no formato `Error`, `AuthGuard`, `PlatformTokenGuard`, `PermissionGuard` + `@RequirePermission` — **verificação:** testes de integração de 401/403/404 (inclusive recurso de outro tenant → 404)
- [x] T11 API: `GET /me`, `GET|PATCH /tenant` (configurações da pipeline, evento `tenant.settings_updated`), `GET /roles` — **verificação:** cenários "Login no console", "Autenticado sem tenant", "Configurações da pipeline" e "Limite de iterações inválido" passam na camada de API
- [x] T12 API: `GET /users`, `PATCH /users/{id}` (status, conta Jira; gancho `onUserDeactivated`), `POST /users/{id}/role-assignments`, `DELETE /role-assignments/{id}` com regra do último admin e eventos — **verificação:** cenários "Último Tenant Admin", "Sem permissão para gerenciar usuários", "Admin informa a conta do Jira" passam
- [x] T13 API: `GET|POST /invitations`, `DELETE /invitations/{id}`, aceitação no primeiro login (cria `User` + atribuições a partir do convite), expiração de 7 dias — **verificação:** cenários de convite (com papel restrito a projeto criado por seed, e-mail inválido, duplicado, expirado) passam
- [x] T14 API: `GET|POST /platform/tenants`, `PATCH /platform/tenants/{id}` com `TenantProvisioningService` (compensação) — **verificação:** cenários "Platform Admin cria tenant", "Platform Admin não lê dados de negócio", "Slug em uso" e o teste de compensação passam
- [x] T15 [P] Script `pnpm platform:create-tenant` — **verificação:** cenário "Script de plataforma sem token" e criação feliz contra a API local

## Fase C — Frontend

- [x] T16 Mockup `design/telas/usuarios-e-papeis.html` (lista, diálogo de convite, configurações da pipeline, estados vazios e de erro) com os textos da spec, nos temas claro e escuro — **verificação:** aprovação do Luigi antes da T18
- [x] T17 Tema shadcn/ui a partir de `design/tokens.json` (claro/escuro), `AppShell` com menu por permissão, login AuthKit e página "sem tenant" — **verificação:** e2e "Login no console", "Autenticado sem tenant" e "menu Usuários e papéis não aparece para Tech Lead"
- [x] T18 Tela Usuários e papéis + Configurações da pipeline conforme o mockup aprovado — **verificação:** e2e de convite, atribuição, desativação, revogação, conta Jira e configurações passam; checagem de acessibilidade (axe) sem violações sérias

## Fase D — Fechamento

- [x] T19 Todos os testes de aceite da feature passando (RF-001, RF-002, RF-003, RF-026)
- [x] T20 Lint, typecheck e CI verdes
- [x] T21 Atualizar `spec.md` se algo mudou; status → concluída
- [x] T22 Adicionar armadilhas novas ao `AGENTS.md`, se houver; rodar a skill `verificacao`

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-01 — A seed do mapeamento de status padrão foi movida para a feature 002 (dona da tabela `status_mappings`); spec atualizada.
- 2026-12-01 — A tabela `projects` (só schema) é criada nesta feature para a FK de `role_assignments.project_id`; API e tela continuam na 003.
- 2026-12-03 — `invitations.invited_by` passa a ser anulável (nulo = Platform Admin); `role_assignments.created_by` na aceitação = `invited_by` ou o próprio usuário. Modelo de dados atualizado (decisão do Luigi).
- 2026-12-03 — Autenticado sem tenant → 403 `NO_TENANT` (novo código no contrato, entra na T01) (decisão do Luigi).
- 2026-12-03 — Tenant suspenso → 403 `FORBIDDEN` em todas as rotas; cenário acrescentado à spec (decisão do Luigi).
- 2026-12-03 — Cenários dependentes da 007/010 ficam pendentes com tag `@depende-007`/`@depende-010` (decisão do Luigi).
- 2026-12-03 — "Recurso de outro tenant pelo id" usa `PATCH /users/{id}`, sem rota nova; spec ajustada (decisão do Luigi).
- 2026-12-03 — `RF-001-isolamento-multi-tenant.feature` alinhado à spec da 001 (usuários); os cenários de projetos ficam com `@depende-003`, pendentes até a 003 (decisão do Luigi).
- 2026-12-03 — T01: contrato ganhou `platformToken` (só em `/platform/*`), resposta `InvitationExpired` (410) e 403 em `GET /me`, códigos `NO_TENANT`, `INVITATION_EXPIRED` e `INTERNAL_ERROR` (500); `required` em `Me.permissions[]` e `PageMeta`. Validação: `pnpm contract:check` (YAML + `$ref` + operationIds únicos), também coberta por teste.
- 2026-12-03 — T03: o bootstrap concede `platform_admin` ao `app_user` com `INHERIT FALSE, SET TRUE` (Postgres 16): `withPlatform` faz `SET LOCAL ROLE platform_admin` e o `app_user` não herda nada sem isso. `citext` também é criada pelo bootstrap.
- 2026-12-03 — T04: policies usam `nullif(current_setting('app.tenant_id', true), '')::uuid`: depois de uma transação com `set_config` local, a mesma conexão devolve `''` (não NULL) e o cast quebraria a consulta em vez de não devolver linhas. As funções `SECURITY DEFINER` (donas: migrator) leem por policies `security_definer_lookup` só de SELECT para o migrator em `tenants`/`users` (com `FORCE RLS`, nem o dono escapa). O drizzle-kit não tem "down": reversão em `migrations/down/<tag>.sql` + `pnpm db:migrate:down`; ciclo aplicar → reverter → aplicar testado localmente.
- 2026-12-03 — T05: testes de isolamento escritos antes da migração (falharam com "relation tenants does not exist") e passando depois; cobrem leitura/escrita/inserção cruzadas, zero linhas sem tenant, FK composta, append-only (grant e trigger), `platform_admin` sem tabelas de negócio e as funções do login.
- 2026-12-03 — T08: todo acesso a dados fica em `packages/db` (`identityRepo`, `eventsRepo`, `projectsRepo`); a API só repassa a transação. O Drizzle embrulha o erro do Postgres em `cause`: `isUniqueViolation`/`isForeignKeyViolation` classificam. Teste das fronteiras de import em `packages/config/tests`.
- 2026-12-03 — T09: o adapter WorkOS valida a configuração no uso (não na subida), para o docker compose subir sem credenciais; o fake é recusado na subida fora de `NODE_ENV=test` (fábrica e construtor). Token do fake = JSON em base64url sem assinatura (por isso só em teste); id da organização do fake = `org_fake_<tenantId>`.
- 2026-12-03 — T10–T14: módulo `identity` ficou em `apps/api/src/modules/identity` (onde o esqueleto já o criou), guards em `apps/api/src/common/guards`. Id de rota que não é uuid → 404. Desativar o último Tenant Admin ativo também é recusado com `LAST_TENANT_ADMIN` (a regra do modelo: "o tenant sempre tem ao menos um tenant_admin"). Eventos do Platform Admin: `actor_type = system`, `actor_id = platform_admin`. O id da conta do Jira não vai para o payload do evento (dado pessoal). Convite pendente vencido aparece como `expired` e é marcado assim ao tentar aceitar ou ao convidar o mesmo e-mail de novo. Falha do provedor no provisionamento → 500 `INTERNAL_ERROR` + organização apagada.
- 2026-12-03 — T15: o script mora em `scripts/platform/create-tenant.ts` (roda com tsx); lógica exportada (`runCreateTenant`) testada contra a API em memória, e o aceite roda o comando `pnpm platform:create-tenant` de verdade.
- 2026-12-03 — T16: mockup feito com os textos da spec; textos que a spec não define estão marcados "proposto" no próprio mockup (botão para esconder os selos). Aguardando aprovação do Luigi antes da T18.
- 2026-12-03 — T17: o console no modo de teste (`IDENTITY_PROVIDER=fake`) lê a sessão do cookie `ip_fake_session` e repassa à API, que é quem valida (e só aceita o fake com `NODE_ENV=test`); em produção, `withAuth()` do AuthKit. `proxy.ts` (Next 16) roda o `authkitProxy` só com WorkOS configurado. Nova variável `API_INTERNAL_URL` (servidor do console → API; no compose, `http://api:3001/api`). Tema gerado de `design/tokens.json` por `pnpm --filter @issue-pilot/web theme:generate`, com teste que falha se divergir. Os cenários de aceite criam tenants pelos fluxos reais (plataforma → convite → primeiro login) e usam slugs com sufixo por execução.
- 2026-12-03 — T16 aprovada pelo Luigi (mockup com os textos propostos).
- 2026-12-03 — T18: sem `GET /projects` (feature 003), o campo Projeto mostra só "Tenant inteiro"; a UI do cenário "Convidar com papel restrito a projeto" fica `@depende-003` (decisão do Luigi). A regra por projeto segue coberta pelos testes de API (T13).
- 2026-12-03 — T19: aceite verde (RF-001, RF-002, RF-003, RF-026): 36 passam; 5 pendentes por decisão — 3 `@depende-003` (projetos na API/tela), 1 `@depende-007` (tokens de CLI), 1 `@depende-010` (`/issue-pilot:list`).
- 2026-12-03 — T20: lint, typecheck, `pnpm test` (234+1 testes) e `pnpm test:e2e` verdes localmente; o job `compose` do CI reproduzido localmente (`docker compose up --build`: health 200, `/` → `/login`). O CI no GitHub ainda não rodou (nada foi enviado).
- 2026-12-03 — T22 (verificação): o `ErrorFilter` logava a pilha com a mensagem do erro, que no Drizzle inclui os parâmetros da consulta (dado pessoal). Corrigido com `describeForLog` + teste; armadilha no AGENTS.md.
- 2026-12-03 — Contrato: `POST /platform/tenants` documenta o 500 (`InternalError`: falha do provedor com compensação), a pedido do Luigi.
