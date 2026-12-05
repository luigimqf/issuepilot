# Plano técnico — Feature 002

> Escrito a partir de `spec.md` (aprovada por Luigi em 2026-12-04). A inconsistência da rota de webhook foi resolvida antes do plano: ADR-0008 (aceita), contrato e modelo de dados já atualizados. Plano aprovado por Luigi em 2026-12-04, com as decisões no fim deste arquivo.

## Resumo da abordagem

Primeiro as interfaces e a criptografia, depois os adapters, a API e as telas. Em `packages/integrations` nascem `IssueTrackerProvider`, `GitProvider`, `WebhookHandler` e `IntegrationAuthProvider` (o fluxo de conexão: montar a URL de autorização, trocar o `code`, conferir escopos), com adapters `jira` e `github` sobre `fetch` injetável, e fakes para os testes. A criptografia é envelope encryption: uma chave de dados por tenant (`tenant_data_keys`), cifrada pela chave-mestra do KMS (`KMS_PROVIDER=aws`) ou pela `LOCAL_MASTER_KEY` (`local`), e as credenciais cifradas com AES-256-GCM. Na API, o módulo `integrations` faz o fluxo OAuth com `state` de uso único no Redis (10 min, ligado a tenant e usuário). No Jira, ao conectar, a API troca o `code`, descobre o `cloudId` do site, confere os escopos, grava as credenciais e sincroniza o webhook (`/webhooks/jira/{integrationId}`, filtrado por `project IN (<chaves dos projetos mapeados>)`; sem projeto mapeado, não há webhook). A sincronização é um serviço reutilizável que a 003 aciona quando o conjunto de projetos muda. No GitHub, a API confere que a instalação pertence ao usuário (token do usuário obtido na instalação) e lê conta e permissões com o JWT do app. Instalação já ligada a outro tenant é recusada, e `setup_action=request` não conecta. Desconectar o GitHub desinstala o app pela API. O token do Jira é renovado sob demanda com trava na linha da integração, porque o refresh token da Atlassian é rotativo. O worker ganha a fila `integrations`, com um job diário que renova os webhooks do Jira antes dos 30 dias. O mapeamento de status tem padrão do tenant semeado na criação (labels `ip:<estado>`), com backfill na migração e sobreposição por projeto resolvida no domínio. No console, as telas **Integrações** e **Mapeamento de status** (mockups aprovados antes).

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Banco (migração) | Migração `0002_integrations`: enums `integration_kind`, `integration_provider`, `integration_status`; tabelas `integrations`, `status_mappings`, `tenant_data_keys`, com RLS + `FORCE` + policy `tenant_isolation` (padrão `nullif(...)`), FKs compostas (`connected_by` → `users`, `project_id` → `projects`). Índices: `(tenant_id, kind)` único; único parcial entre tenants `(provider, external_account_id) WHERE provider='github' AND status<>'disconnected'`; `status_mappings` único em `(tenant_id, coalesce(project_id, uuid_nil), state)`; check "status ou ao menos uma label". Backfill: 12 linhas `ip:<estado>` por tenant existente (um `DO` que faz `set_config('app.tenant_id', ...)` por tenant, porque o `FORCE RLS` vale para o migrator). Coluna extra `webhook_jql text` em `integrations` (filtro registrado, para saber se precisa refazer). Down em `migrations/down/0002_integrations.sql`. `webhook_deliveries` e a função de lookup por instalação ficam na 009 | `packages/db/src/schema/integrations.ts`, `packages/db/migrations/0002_integrations.sql`, `packages/db/src/repositories/{integrations,status-mappings,tenant-data-keys}.ts` |
| Contrato (OpenAPI) | Já feito: rotas de webhook (ADR-0008), `setup_action`/`error` no callback, descrição de `externalAccount`. **A fazer em T01:** (a) `projectKey` opcional em `GET /integrations/issue-tracker/statuses` (sem ele, todos os status do site: o padrão do tenant não tem projeto); (b) `StatusMapping` ganha `source: tenant\|project` (só leitura) para a tela distinguir herdado de sobreposto; (c) `StatusMapping.externalStatus` passa a guardar o **id** do status, com `externalStatusName` (só leitura, gravado no save), porque nome de status muda no Jira; (d) `404` em `PUT/GET /status-mappings` para `projectId` de outro tenant ou inexistente; (e) `424` em `POST /integrations/{id}/test` quando o fornecedor não responde | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md` (colunas de `status_mappings`) |
| Domínio | `IssueState` com rótulos pt-BR; `StatusMapping` + `resolveEffectiveMapping(tenantDefaults, projectOverrides)`; validação "status ou label" e formato de label do Jira (sem espaço, ≤ 100); `defaultStatusMappings()` (`ip:<estado>`); `missingScopes(required, granted)`; eventos `integration.connected`, `integration.disconnected`, `integration.status_changed`, `status_mapping.updated` | `packages/domain/src/integrations/*.ts`, `packages/domain/src/events/*.ts` |
| Integrações | Interfaces da spec (+ `listStatuses(projectKey?)`) e `IntegrationAuthProvider`; adapter **jira**: OAuth 3LO (`/authorize`, `/oauth/token`, `accessible-resources` → `cloudId`), REST v3 via `api.atlassian.com/ex/jira/{cloudId}`, `registerWebhook(jql)`/`refreshWebhooks`/`deleteWebhooks` (webhook dinâmico não se edita: mudar o filtro = apagar e registrar de novo), `JiraWebhookHandler.verify` (JWT HS256 com o client secret, via `jose`); adapter **github**: JWT do app (RS256, `jose`), token de instalação em memória (expira em 1 h, nunca gravado), troca do `code` do usuário e checagem de `/user/installations`, `uninstall(installationId)` (`DELETE /app/installations/{id}`), `GithubWebhookHandler.verify` (HMAC + `timingSafeEqual`); `toDomainEvents` só com a assinatura e testes de verificação (a conversão é da 009/014); fakes com cenários (`ok`, `missing_scopes`, `revoked`, `cancelled`) | `packages/integrations/src/{issue-tracker,git,webhooks,auth}/*.ts`, `packages/integrations/src/{jira,github,fake}/**` |
| Criptografia | `CredentialCipher` (interface) + `EnvelopeCipher` com `MasterKeyProvider` `local` (AES-KW com `LOCAL_MASTER_KEY`) e `aws` (`GenerateDataKey`/`Decrypt`); cria a chave de dados do tenant na primeira gravação; a chave em claro só fica em memória durante a operação | `packages/integrations/src/crypto/*.ts` (fornecedor AWS fica fora do domínio) |
| Contratos (Zod) | `Integration`, `IntegrationProvider`, `OAuthStartResponse`, `OAuthCallbackQuery`, `IssueTrackerStatus`, `StatusMapping`, `StatusMappingsPut` | `packages/contracts/src/integrations.ts` |
| Backend | Módulo `integrations`: `IntegrationsController` (`GET /integrations`, `POST .../oauth/start`, `GET .../oauth/callback`, `POST /{id}/test`, `DELETE /{id}`, `GET /issue-tracker/statuses`), `StatusMappingsController`; `OAuthStateStore` (Redis, `SET NX EX 600` + `GETDEL`); `IntegrationConnectionService` (troca, escopos, gravação cifrada, registro do webhook, evento na mesma transação); `IntegrationCredentialsService` (descriptografa e renova o token do Jira com `SELECT ... FOR UPDATE`); `JiraWebhookSyncService.sync(tx, tenantId)` (lê os projetos ativos com chave do Jira, compara com o filtro registrado e apaga/registra; exportado para a 003); `IntegrationDisconnectService` (Jira: apaga webhooks e credenciais; GitHub: desinstala o app e marca desconectada); callback sempre redireciona para `${APP_URL}/integracoes?resultado=<conectado\|cancelado\|escopos\|instalacao_em_uso\|pedido_enviado\|erro>&fornecedor=<p>`; provisionamento de tenant passa a semear o mapeamento padrão (`enterTenant`); fábrica de adapters por env (`INTEGRATIONS_PROVIDER=fake` só com `NODE_ENV=test`, como a identidade) | `apps/api/src/modules/integrations/**`, `apps/api/src/modules/identity/tenant-provisioning.service.ts`, `apps/api/src/infra/{tokens,infra.module}.ts`, `apps/api/src/config.ts` |
| Worker | Fila `integrations` com job repetível `jira.webhooks.refresh` (diário; renova webhooks que vencem em ≤ 7 dias; falha → integração `error` + `integration.status_changed`) | `apps/worker/src/queues.ts`, `apps/worker/src/integrations/**` |
| Frontend | Mockups `design/telas/integracoes.html` e `design/telas/mapeamento-de-status.html` (aprovação antes do código); tela **Integrações** (cards Jira/GitHub com selo de status, site/organização, escopos faltando, Conectar/Testar conexão/Desconectar com confirmação, mensagens pelo `resultado` da URL); tela **Mapeamento de status** (12 linhas "nome pt-BR (técnico)", select de status do Jira, labels em chips, seletor Padrão do tenant/projeto, herdado vs sobreposto); itens no menu por permissão | `apps/web/app/(console)/integracoes/**`, `apps/web/app/(console)/mapeamento-de-status/**`, `apps/web/components/app-shell/**` |
| Infra / configuração | Novas variáveis no `.env.example`: `WEBHOOK_BASE_URL` (já incluída) e `INTEGRATIONS_PROVIDER` (`real`\|`fake`). Os escopos do Jira ficam fixos no código (sem `JIRA_OAUTH_SCOPES`). Nenhum recurso AWS novo: a chave KMS e o segredo `external` já existem no Terraform; conferir se a task role da api/worker tem `kms:GenerateDataKey`/`kms:Decrypt` | `.env.example`, `infra/terraform/modules/environment/*.tf` (só leitura/ajuste de IAM, se faltar) |

Escopos e permissões pedidos:
- **Jira (classic scopes):** `read:jira-work`, `write:jira-work`, `read:jira-user`, `manage:jira-webhook`, `offline_access`.
- **GitHub App:** `metadata: read`, `contents: write` (ler `CLAUDE.md` e criar branch), `pull_requests: write`; eventos `push`, `pull_request`, `pull_request_review`.

## Dependências novas

- `@aws-sdk/client-kms` (integrations): `GenerateDataKey`/`Decrypt` da chave-mestra (Q13). Só é carregado com `KMS_PROVIDER=aws`.
- `ioredis` (api): guardar o `state` do OAuth com TTL e uso único. Já é dependência do worker; o Redis já está no compose e na AWS.
- `bullmq` já existe no worker. `jose` já existe em integrations (JWT do GitHub App e verificação do JWT do Jira).
- Nenhum SDK do Jira nem Octokit: os adapters usam `fetch` injetável, o que permite testá-los sem rede e sem dependência a mais.

## Estratégia de testes

- **Aceite / e2e:** `tests/acceptance/RF-005-integracoes.feature` e `RF-006-mapeamento-de-status.feature` com **todos** os cenários da spec, usando os fakes. A URL de autorização do fake aponta direto para o callback com um `code` de cenário (`fake-ok`, `fake-missing-scopes`); "cancelado" chega com `error=access_denied`; "token revogado" é um estado do fake.
- **Integração (Vitest + Postgres real):**
  - isolamento RLS de `integrations`, `status_mappings` e `tenant_data_keys` (A não lê, não altera, não insere em B; sem tenant, zero linhas);
  - índice único de instalação do GitHub entre tenants; `(tenant_id, kind)` único;
  - backfill da migração: tenants existentes ficam com 12 mapeamentos; criação de tenant semeia os 12;
  - `GET /integrations` sem `encryptedCredentials` nem nada parecido com token (varre o JSON);
  - `state` inválido, expirado ou reusado → redireciona com `resultado=erro` sem gravar nada;
  - PO recebe 403 `FORBIDDEN` em `oauth/start`; PO pode `PUT /status-mappings`;
  - `projectId` de outro tenant em `/status-mappings` → 404;
  - renovação do token do Jira concorrente: duas chamadas, um refresh só.
- **Unitários:** `resolveEffectiveMapping`, validação de mapeamento e de label, `missingScopes`, `defaultStatusMappings`; `EnvelopeCipher` (ida e volta, chave errada falha, IV único); verificação HMAC do GitHub com o vetor da documentação (`It's a Secret to Everybody`/`Hello, World!`); JWT do Jira válido, expirado e com segredo errado; adapters Jira/GitHub contra respostas gravadas (fetch falso): `listStatuses`, `registerWebhook`, `refreshWebhooks`, troca de `code`, `/user/installations` sem a instalação → recusa.
- **Contrato:** paridade Zod × OpenAPI para as rotas da 002; `pnpm contract:check`.
- **Verificação manual com fornecedores reais (fora do CI):** túnel HTTPS local + site Jira gratuito + GitHub App de desenvolvimento. Roteiro em T-final: conectar Jira, conferir o webhook registrado (`GET /rest/api/3/webhook`), forçar a renovação, revogar o app no Atlassian e testar a conexão; instalar o GitHub App numa organização de teste e desconectar.

## Riscos e decisões

- **ADR-0008 (aceita em 2026-12-04):** rota por fornecedor; segredo do app em vez de segredo por integração; tenant do GitHub pela instalação.
- **Formato do JWT do webhook do Jira:** a Atlassian só diz que vem "assinado com o client secret do app". As claims (`iss`, `exp`, `qsh`?) não estão documentadas. O verificador da 002 checa assinatura e `exp`; as demais claims são conferidas com uma entrega real pelo túnel antes da 009 depender disso.
- **Base URL do webhook do Jira:** a documentação exige "a mesma base URL do app". No local, o callback OAuth e o `WEBHOOK_BASE_URL` precisam estar no túnel. O túnel gratuito do ngrok mostra uma página de aviso em navegações do browser (callback OAuth): basta clicar uma vez. Webhooks não passam por ela.
- **`installation_id` falsificável:** o GitHub avisa que o setup URL pode ser chamado com id forjado. Por isso a instalação só é aceita se aparecer em `/user/installations` do usuário que autorizou (opção "Request user authorization (OAuth) during installation").
- **`state` volta no fluxo de instalação do GitHub?** A documentação lida não confirma que `installations/new?state=` devolve o `state` no callback. Se não devolver, o plano B é o `state` do fluxo OAuth de usuário que acompanha a instalação. Validar no primeiro teste manual, antes da tela.
- **Refresh token rotativo da Atlassian:** dois refreshes paralelos invalidam o token. Mitigado com `SELECT ... FOR UPDATE` na linha da integração durante o refresh.
- **Webhook do Jira expira em 30 dias:** job diário renova os que vencem em ≤ 7 dias. Falhas repetidas deixam a integração "Com erro" (o alarme de webhooks é de outra feature, ver `infra/README`).
- **Backfill sob `FORCE RLS`:** o migrator também obedece às policies. O `DO` define `app.tenant_id` por tenant antes de inserir.
- **Labels padrão:** `ip:<estado>` literal (`ip:spec_review`). O exemplo da spec (`ip:spec-review`) é uma label escolhida pelo usuário, não o padrão.

## Decisões aprovadas (Luigi, 2026-12-04)

1. **Filtro do webhook do Jira:** `project IN (<chaves dos projetos mapeados>)`. O webhook é registrado ao conectar se já houver projeto com chave do Jira, e refeito quando o conjunto muda (a 003 aciona `JiraWebhookSyncService`). Sem projeto mapeado, não há webhook.
2. **Instalação do GitHub já ligada a outro tenant:** recusada com "Esta instalação do GitHub já está conectada a outra conta do issue-pilot.".
3. **`setup_action=request`:** não conecta; mostra "Pedido enviado ao dono da organização no GitHub. Depois da aprovação, clique em Conectar GitHub de novo.".
4. **Desconectar o GitHub:** desinstala o app pela API (`DELETE /app/installations/{id}`). A confirmação avisa a desinstalação (texto na spec).
5. **Sobreposição por projeto:** na 002, só API e testes (projetos semeados). O seletor de projeto na tela chega com a 003.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (fornecedores só em `packages/integrations`; domínio sem I/O; ORM só em `packages/db`)
- [x] Contrato atualizado antes do código (rotas de webhook já atualizadas; ajustes restantes em T01)
- [x] Testes de aceite antes da implementação (Fase A)
- [x] Sem segredos no código; variáveis novas no `.env.example`
