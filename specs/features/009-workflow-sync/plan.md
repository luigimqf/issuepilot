# Plano técnico — Feature 009

> Escrito pelo agente a partir de `spec.md` (prompt P4b). Revisado por você antes das tarefas.
> Base: `main` em `840b1f4` (008 mergeada), branch `feat/009-workflow-sync`.

## Resumo da abordagem

A máquina de estados entra em `packages/domain` como uma tabela pura de transições (de, para, atores, efeitos), com uma função de decisão que devolve a transição, `INVALID_TRANSITION` ou "ator errado". A tabela `issues` nasce aqui. Quem transiciona (a rota da API e o job de timeout do worker) chama a decisão do domínio e grava pelo mesmo repositório de `packages/db`, que muda `issues.state` com `UPDATE` condicional e grava o `issue.transitioned` na mesma transação. Depois do commit, um job na fila nova `workflow` deixa o Jira igual ao mapeamento efetivo do estado **atual** da tarefa (status e labels), com 8 tentativas e espera exponencial até 1 h. Comentários usam a mesma fila. A API recebe os webhooks (assinatura, site, idempotência), normaliza a entrega com o `WebhookHandler` e enfileira; o worker decide se há divergência e reenfileira a sincronização. O push do GitHub continua na API (decisão de 2026-12-09).

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `POST /issues/{issueKey}/transitions`: descrição com a regra dos atores (usuário com `pipeline.execute`, agente pelo header, sistema e webhook fora da rota); resposta 400 (`ValidationError`, hoje ausente); 403 passa a cobrir "transição de outro ator"; 409 com a mensagem da spec; a resposta traz `externalSyncStatus: pending`. Referência ao parâmetro `AgentHeader`.
2. `POST /issues/{issueKey}/comments`: descrição (enfileirado depois do commit, 8 tentativas, o corpo não vai para o evento); referência ao `AgentHeader`; 503 quando a fila não aceita o job (sem fila não há onde guardar o comentário).
3. `POST /webhooks/github`: descrição reescrita. Push continua processado antes da resposta (sai "a 009 passa a enfileirar"); `installation` com ação `deleted` desconecta a integração (202); demais eventos de instalação conhecida: 200, gravados como `ignored`; instalação sem integração ativa: 200, sem gravar. `x-feature` continua `003-projetos-repositorios` (texto livre, cita a 009 e a 014 na descrição).
4. `POST /webhooks/jira/{integrationId}`: descrição com o que a 009 processa (tarefa conhecida com status ou labels divergentes) e o que fica `ignored`; resposta 503 quando a fila não aceita o job (o Jira reentrega; a linha fica `failed` e é retomada por `claimDeliveryForRetry`).
5. `HealthCheck`: nenhum campo novo; a chave nova `integrations.status_sync` entra no exemplo/descrição do catálogo.
6. `Error.code`: nenhum código novo.

### `contracts/modelo-de-dados.md`

1. `Issue`: "criada na feature 009, migração `0014_issues`"; campo novo `external_sync_error text` (código da última falha: `status_not_found`, `transition_unavailable`, `not_found`, `forbidden`, `revoked`, `unavailable`; nulo quando `synced`/`pending`); `external_sync_status` com padrão `pending` e check dos três valores; índice parcial `(tenant_id, project_id) WHERE external_sync_status = 'failed'` (saúde e reenfileiramento ao salvar o mapeamento). `gate_iteration` zera ao entrar em `implementing` vindo de `spec_approved`, `impl_review` ou `in_code_review` (ver "Margens").
2. `AiUsageRecord`: FK composta `(tenant_id, issue_id)` → `issues` (todas as linhas atuais têm `issue_id` nulo; FK normal, sem `NOT VALID`).
3. `DomainEvent`: tipos novos na lista: `issue.transitioned` (payload: `reason` opcional, `trigger`: `api` ou `timeout`), `issue.external_synced` (payload: estado, id do status aplicado ou nulo, labels aplicadas), `issue.external_sync_failed` (payload: estado e código do erro), `issue.external_change_detected` (ator `webhook`; payload: o que divergiu), `issue.comment_requested` (payload: id do comentário e tamanho, nunca o texto), `issue.comment_posted`, `issue.comment_failed`. `integration.disconnected` ganha `reason: installation_deleted` com ator `webhook`.
4. `WebhookDelivery`: a 009 grava também as entregas `ignored` de tenant conhecido; retenção pela função `purge_webhook_deliveries(before)` (definer) chamada pelo job diário.
5. `Integration`: lookup sem tenant novo, `jira_integration_by_id(integration_id)` → `(tenant_id, integration_id, external_account_id, status)`, para a rota do webhook do Jira.
6. Funções `SECURITY DEFINER` novas para os jobs que olham todos os tenants, todas devolvendo só ids: `issues_spec_generating_timed_out(before)` → `(tenant_id, issue_id)`; `issues_pending_sync(before)` → `(tenant_id, issue_id)`. Cada uma com policy `security_definer_lookup` na tabela, no padrão da `0001_identity`.
7. "Regras de integridade": `issues.previous_state` é gravado ao entrar em `spec_generating`.

### `packages/contracts` (Zod)

`src/issues.ts` novo: `issueSchema`, `issueTransitionInputSchema`, `issueCommentInputSchema`, `EXTERNAL_SYNC_STATUSES`. `src/config-health.ts`: chave nova em `HEALTH_CHECK_ORDER`. Testes de paridade Zod × OpenAPI para os três schemas (`Issue` é escrito com propriedades explícitas; o helper não lê `allOf`).

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/{issues,config-health,index}.ts`, `packages/contracts/tests/issues-parity.test.ts` |
| Domínio | `workflow/state-machine.ts`: `TRANSITIONS` (as 22 linhas do glossário, cada uma com os atores permitidos), `decideTransition({ from, to, actor })` → `{ ok, effects }` ou `{ error: "invalid" \| "actor_not_allowed" }`, efeitos (`previousState` ao entrar em `spec_generating`, zerar `gateIteration`), `timeoutTarget(previousState)`, mensagem "Não é possível passar de {de} para {para}.". `workflow/sync.ts`: `planExternalSync({ state, mapping, currentStatusId, currentLabels })` → status a aplicar (ou nenhum) e labels finais (tira as labels de todos os estados do mapeamento efetivo, põe as do estado atual, mantém as demais), `isInSync(...)`, `syncBackoffMs(attempt, baseMs)` (exponencial com teto de 1 h), `SYNC_MAX_ATTEMPTS = 8`. `workflow/jobs.ts`: fila `workflow`, nomes, dados, opções e ids dos jobs. `workflow/events.ts`: tipos de evento. `config-health/{catalog,evaluate}.ts`: checagem `integrations.status_sync` (aviso), alimentada por `snapshot.staleMappedStatuses` | `packages/domain/src/workflow/*`, `packages/domain/src/config-health/*`, `packages/domain/src/events/domain-event.ts`, `packages/domain/src/index.ts` |
| Banco | Migração `0014_issues` (gerada + parte manual: RLS com `nullif(current_setting('app.tenant_id', true), '')::uuid`, `FORCE`, grants sem `DELETE` para o `app_user`, FK de `ai_usage_records`, as três funções definer e as policies `security_definer_lookup`, `purge_webhook_deliveries`, `jira_integration_by_id`) e `down/0014_issues.sql`. Schema `issues.ts`. Repositório `issues.ts`: `findByKey` (com `lock`), `insertIssue` (testes e 010), `applyTransition` (UPDATE condicional em `state = from` + `appendEvent`, mesma transação), `markSyncResult` (condicional em `state_changed_at`), `listFailedSync`, `requeueFailedSync`, `listStaleMappedStates`. `webhook-deliveries.ts`: `insertDelivery` aceita status inicial `ignored`. `DbClient`: `findJiraIntegration`, `listTimedOutSpecGenerating`, `listIssuesPendingSync`, `purgeWebhookDeliveries` (lookups sem tenant ficam no cliente, não nos repositórios) | `packages/db/src/schema/{issues,ai,index}.ts`, `packages/db/src/repositories/{issues,webhook-deliveries}.ts`, `packages/db/src/client.ts`, `packages/db/migrations/0014_issues.sql`, `packages/db/migrations/down/0014_issues.sql` |
| Integrações | `JiraWebhookHandler.toDomainEvents`: `jira:issue_updated` com item `status` ou `labels` no `changelog` → `WebhookEvent` `issue.status_changed`/`issue.labels_changed` (só id e chave da tarefa, id do status, labels); o resto → vazio. `GithubWebhookHandler.toDomainEvents`: `installation` + `deleted` → `installation.deleted`. Fake: tarefa desconhecida deste processo nasce sob demanda em modo remoto (o worker do e2e é outro processo, como já acontece com as instalações); token de cenário `unavailable` já responde 503 | `packages/integrations/src/jira/jira-webhook-handler.ts`, `packages/integrations/src/github/github-webhook-handler.ts`, `packages/integrations/src/fake/fake-integrations.ts`, `packages/integrations/src/webhooks/webhook-handler.ts` (comentário) |
| API | Módulo `workflow`: `IssuesController` (`POST /issues/:issueKey/transitions`, `POST /issues/:issueKey/comments`, `@RequirePermission("pipeline.execute", { anyScope: true })`), `WorkflowService` (acha a tarefa, confere o escopo: 404 em projeto que o usuário não enxerga, 403 sem a permissão ali; ator por `actorOf(auth)`; decisão do domínio; `issuesRepo.applyTransition`; enfileira depois do commit), `IssueCommentsService`, `mappers.ts`. `JiraWebhooksController`/`Service` no módulo `workflow` (verifica o JWT, acha a integração sem tenant, compara o `cloudId`, grava a entrega, enfileira, 202/200/401/503). `GithubWebhooksService`: `installation.deleted` → `IntegrationAdminService.disconnectByWebhook` (método novo, mesma gravação do desconectar, ator `webhook`); eventos não tratados de instalação conhecida → `ignored`. `StatusMappingsService.replace`: depois do commit, reenfileira as tarefas `failed` do escopo. `config-health/snapshot.ts`: `staleMappedStatuses` (estados com tarefa `failed` por `status_not_found`, com o nome do status mapeado). `infra/queues.ts`: `IssueSyncQueue` (nunca rejeita; a varredura cobre), `IssueCommentQueue` e `WebhookEventsQueue` (rejeitam: viram 503) | `apps/api/src/modules/workflow/*`, `apps/api/src/modules/projects/github-webhooks.service.ts`, `apps/api/src/modules/integrations/{integration-admin,status-mappings}.service.ts`, `apps/api/src/modules/config-health/snapshot.ts`, `apps/api/src/infra/{queues,tokens,infra.module}.ts`, `apps/api/src/config.ts`, `apps/api/tests/helpers.ts` (filas simuladas, `seedIssue`) |
| Worker | Fila `workflow`. `workflow/issue-sync.ts`: lê tarefa, mapeamento efetivo e integração; `getIssue` no Jira; aplica `planExternalSync`; marca `synced` só se o estado não mudou no meio (senão enfileira de novo); erro passageiro → nova tentativa com `syncBackoffMs`; na última, `failed` + `external_sync_error` + evento (com `listStatuses` para separar `status_not_found`). `workflow/issue-comment.ts`. `workflow/webhook-events.ts`: tarefa desconhecida → `ignored`; divergente → evento `issue.external_change_detected` + `issue.sync`; `processed`. `workflow/spec-timeout.ts`: a cada 10 min, `spec_generating` há mais de 2 h → estado anterior (ator `system`, motivo `timeout`) + sync; aceita `{ tenantId }` no job para rodar num tenant só. `workflow/sync-sweep.ts`: a cada 10 min, reenfileira `pending` há mais de 15 min (o id do job barra repetição). `workflow/deliveries-purge.ts`: diário, 05:00 UTC. Estratégia de backoff registrada no `Worker` (`settings.backoffStrategy`) | `apps/worker/src/workflow/*`, `apps/worker/src/{queues,main}.ts` |
| MCP server / plugin | `tools/workflow.ts`: `transition_issue` (`issueKey`, `to`, `reason?`, `agent?`) e `add_issue_comment` (`issueKey`, `body`, `agent?`), por `guarded(deps, "pipeline", …)`; saem de `pending.ts`. Textos em `messages.ts`. Versão do plugin sobe (`version.ts` e `plugin.json`) | `apps/mcp-server/src/tools/{workflow,pending}.ts`, `apps/mcp-server/src/{server,messages,version}.ts`, `plugin/.claude-plugin/plugin.json`, `plugin/README.md` |
| Web | Nenhuma tela nova. A tela Início mostra o item novo da saúde sem mudança de código (os textos vêm da API); confiro o link "resolver" para `/mapeamento-de-status` | `apps/web/app/(console)/inicio/health-options.ts` (só se o grupo precisar de ajuste) |
| Infra / configuração | Variável nova `ISSUE_SYNC_BACKOFF_BASE_MS` (padrão 60000; 200 no e2e) em `.env.example`, `docker-compose.yml` (worker) e `playwright.config.ts`. Limpeza dos testes: `retire-test-ai-work.ts` passa a marcar `synced` as tarefas dos tenants da execução | `.env.example`, `docker-compose.yml`, `playwright.config.ts`, `tests/support/retire-test-ai-work.ts` |
| Docs | Notas "Deixado pronto pela 007" das specs 011 e 012 corrigidas; nota "Deixado pronto pela 009" nas specs 010 a 014; `specs/features/README.md`; armadilhas novas no `AGENTS.md` (fechamento) | `specs/features/01{0,1,2,3,4}-*/spec.md`, `AGENTS.md` |

Fronteiras de import: o domínio continua sem fornecedor e sem I/O; o Drizzle só em `packages/db`; a API não importa `@issue-pilot/ai` nem `@issue-pilot/rules`; `apps/mcp-server` só importa `@issue-pilot/contracts`. `packages/db` não depende do domínio: por isso a decisão (domínio) e a gravação (`applyTransition`) são chamadas por quem transiciona, em vez de um serviço único num pacote novo.

## Tabela nova: `issues`

- Campos do modelo de dados, mais `external_sync_error`. `tenant_id NOT NULL`, FKs compostas com `tenant_id` (`project_id`, `assignee_user_id`).
- RLS habilitado e forçado, policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid`; policies `security_definer_lookup` para as duas funções dos jobs.
- `app_user` sem `DELETE` (exclusão proibida): a tabela entra em `NO_DELETE_TABLES` do teste genérico de isolamento.
- Migração `0014_issues.sql` com `down/0014_issues.sql`; conferida com `pnpm db:migrate`, `pnpm db:migrate:down`, `pnpm db:migrate`.
- Testes: `packages/db/tests/isolation.test.ts` (linha nova em `BUSINESS_TABLES`), exemplo novo em `RF-001-isolamento-multi-tenant.feature`, `packages/db/tests/issues-repo.test.ts`.

## Pendências herdadas

| Origem | Pendência | Como é atendida |
|---|---|---|
| 002 (spec, terceira revisão) | Ignorar entrega do Jira com `cloudId` diferente do site da integração | `JiraWebhooksService`: 200, sem gravar; cenário "Webhook do Jira de outro site" |
| 002 (T27) | `X-Atlassian-Webhook-Identifier` como id da entrega; `jti` como reforço | Idempotência pelo header (já devolvido pelo `verify`); `jti` fica de fora (o header basta e o contrato só cita ele) |
| 002 (T15) | Aceitar `installation` e `installation_repositories`; `installation.deleted` | `deleted` desconecta; os outros ficam `ignored` |
| 002 (plano) | `toDomainEvents` dos dois handlers | Implementados para o que a 009 trata; PR fica para a 014, tarefa criada/editada para a 010 |
| 003 (plano, contrato) | Levar o push para a fila | Não é feito (decisão de 2026-12-09); o contrato é corrigido |
| 003 (plano, modelo de dados) | Gravar os demais eventos e retenção de 30 dias | Entregas `ignored` de tenant conhecido e job `webhooks.deliveries.purge` |
| 004 (Registro) | Integração Jira de um tenant local com `webhook_jql` nulo apesar do projeto `PAG` | Dado local, não código: confiro no roteiro manual; o job diário `jira.webhooks.reconcile` corrige a diferença |
| 005 (plano) | `ai_usage_records.issue_id` sem FK | FK composta na `0014_issues` |
| 007 (notas nas specs 011 e 012) | `transition_issue` e `add_issue_comment` "entram" na 011 e na 012 | Implementadas aqui; notas e `pending.ts` corrigidos |
| 008 (nota na spec 009) | "Mapeamento de status desatualizado" no catálogo, na ordem e no snapshot | Checagem `integrations.status_sync` nos dois lados, com os testes de paridade e de textos |
| 008 (nota na spec 009) | Push que muda o `CLAUDE.md` revalida e enfileira depois do commit | Ordem mantida: o trecho do push não muda |
| 011 (spec) | Timeout de 2 h de `spec_generating` | Job `issues.spec_generating.timeout` |

## Estratégia de testes

| Cenário da spec | Aceite (`RF-014-maquina-de-estados.feature`) | API / worker | Unidade |
|---|---|---|---|
| Transição válida sincroniza com o Jira | Rota + espera (`expect.poll`) pelo evento `issue.external_synced` com status "Aprovado" e label | `workflow.test.ts`: estado, evento e job na mesma requisição; falha ao gravar o evento desfaz o estado. `issue-sync.test.ts` (worker): o fake do Jira fica com o status e a label | `planExternalSync` |
| Transições inválidas (5 exemplos) | Os 5 exemplos pela rota | 409 e mensagem | Todas as 132 combinações de estados: as 22 válidas passam, as demais dão `invalid` |
| Transição de outro ator | Developer em `in_code_review → done` | 403; agente errado; agente certo | Atores por transição |
| Estado sem status mapeado | Evento com status nulo e a label | Worker: `transition` não é chamado | `planExternalSync` |
| Labels de estados anteriores são removidas | Evento sem `ip:spec-review` | Worker: labels do fake; label alheia e `issue-pilot` mantidas | `planExternalSync` |
| Jira indisponível | Integração conectada com `fake-unavailable`: estado muda, `pending`; depois de reconectar com `fake-ok`, chega a `synced` | Worker: erro passageiro relança; `syncBackoffMs` | 8 tentativas, teto de 1 h |
| Falha permanente | Status mapeado inexistente (gravado direto no banco) + `ISSUE_SYNC_BACKOFF_BASE_MS` baixo: `failed` e o item na saúde | Worker: última tentativa grava `failed` e `status_not_found`; `config-health.test.ts`: o item, e some ao salvar o mapeamento | Catálogo e textos (paridade com a spec) |
| Webhook com assinatura inválida | 401 nas duas rotas | Nada gravado | — |
| Webhook repetido | Mesma entrega duas vezes: 202 e 200, um evento só | `jira-webhooks.test.ts`, `github-webhooks.test.ts` | — |
| Webhook do Jira de outro site | 200 e nenhuma linha | idem | — |
| GitHub App desinstalado | Integração desconectada e evento | `github-webhooks.test.ts` | `toDomainEvents` |
| Timeout de spec_generating | Tarefa com `state_changed_at` antigo (gravada direto), job enfileirado pelo teste com `{ tenantId }` | `spec-timeout.test.ts`: os três estados anteriores, `previous_state` nulo, menos de 2 h não muda | `timeoutTarget` |
| Mudança manual de status no Jira | Entrega assinada com `FAKE_WEBHOOK_SECRETS.jira` e `iss: FAKE_JIRA_CLIENT_ID`: estado igual, evento `issue.external_change_detected` e novo `issue.external_synced` | `webhook-events.test.ts`: divergente reenfileira; igual ao mapeado não (evita o laço com o webhook que a nossa própria transição gera) | `isInSync` |

Outros: isolamento de `issues` (banco e RF-001); paridade Zod × OpenAPI; ferramentas MCP em `apps/mcp-server/tests/workflow.test.ts` e um cenário de CLI no aceite (`rodo` a transição pela `CliSession`); `plugin.test.ts` (versão); `schedulers.test.ts`; retenção das entregas; `boundaries.test.ts` sem mudança.

Limite do aceite: o fake do Jira do worker vive em outro processo e o teste não o enxerga. "O Jira mostra o status" é conferido no aceite pelo evento `issue.external_synced` (que registra o que foi aplicado) e, contra o estado do fake, no teste do worker.

## Dependências novas

- Nenhuma em produção. `bullmq` como devDependency da raiz, para o aceite enfileirar o job de timeout na fila `e2e` (já está no catálogo do workspace; uso só em `tests/support`). Se preferir não ter, o cenário de timeout fica só no teste do worker.

## Riscos e decisões

**Decisões que merecem registro**
- Proponho não abrir ADR: a fila e o worker são a stack da constituição, e manter o push na API é a decisão da 003 confirmada. Se você quiser registrar "o que roda na API e o que vai para a fila nos webhooks" como ADR-0012, entra na Fase A.

**Margens da spec (o que escolhi; diga se quer outro caminho)**
1. Espera entre tentativas: 1, 2, 4, 8, 16, 32 e 60 min (cerca de 2 h até `failed`).
2. Credencial do Jira revogada ou integração desconectada: `failed` na hora, sem as 8 tentativas (não se resolve sozinho, e cada tentativa chamaria a Atlassian).
3. Checagem nova da saúde com chave própria (`integrations.status_sync`), logo depois de `integrations.status_mapping`: uma chave só não comporta as duas mensagens ao mesmo tempo. Com mais de um status apagado, a mensagem cita o primeiro na ordem da pipeline. **Falta um texto:** o título do item (mostrado quando está ok). Proponho "Status do Jira em dia"; precisa entrar na tabela de textos da spec antes do código.
4. Comentário sem tabela própria: o texto vive só no job (Redis) até ser publicado. Uma nova tentativa depois de uma resposta perdida do Jira pode duplicar o comentário. Uma tabela de saída resolveria, mas a spec não lista entidade nova.
5. `gate_iteration` não zera em `escalated → implementing` (o modelo só fala em "vindo de checkpoint"); a 013 decide.
6. Laço de webhooks: a nossa transição no Jira gera uma entrega; como o status já é o mapeado, ela termina `processed` sem novo job.

**Riscos**
- Jobs que olham todos os tenants (`timeout`, `sync.sweep`) no worker do compose (modo real) pegariam tarefas de teste do banco local e tentariam o Jira real com token fake. Não há custo de IA, e as margens 2 e a limpeza dos testes (tarefas dos tenants da execução marcadas `synced`) cortam as chamadas. Rodar um pacote direto pula a limpeza, como hoje.
- Duas transições seguidas: o job tem um id por tarefa e lê o estado na hora de rodar; se o estado mudar durante a execução, ele não marca `synced` e se reenfileira.
- `installation.deleted` desconecta sem confirmação humana: uma entrega forjada exigiria o segredo do app (mesma confiança do push).
- A rota genérica aceita `spec_review → spec_approved` até a 011 fechá-la: fica anotado na spec da 011.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (máquina pura no domínio, ORM só em `packages/db`, fornecedor atrás de interface, sincronização assíncrona, idempotente e com retry)
- [x] Contrato atualizado antes do código (lista acima, Fase A)
- [x] Testes de aceite antes da implementação (`RF-014`, exemplo novo em `RF-001`)
- [x] Sem segredos no código; variável nova no `.env.example`
