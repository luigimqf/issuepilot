# Feature 010 — Entrada na pipeline, Definition of Ready e comandos de consulta

- **Requisitos do PRD:** RF-015, RF-016
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Trazer as tarefas do Jira para a pipeline, validar a Definition of Ready contra o template do tipo (`needs_info` ou `ready`, com comentário ao PO quando falta algo) e dar ao dev os comandos `/issue-pilot:list`, `/issue-pilot:show` e `/issue-pilot:status`.

## Escopo

**Inclui**
- Importação/atualização de `issues` a partir de webhooks do Jira (criada, editada, atribuída) e sob demanda no `list`, só para tarefas com a label `issue-pilot` em projeto mapeado.
- Validação da DoR: campos obrigatórios do template do tipo + critérios adicionais do perfil da empresa (`IssueTrackerProvider.validateTemplate`).
- Comentário no Jira listando os campos faltando; nova validação quando a tarefa é editada.
- Vínculo do assignee do Jira com o `User` (Q9).
- Comandos `plugin/commands/list.md` (filtros `--status`, `--type`), `show.md`, `status.md`.
- Ferramenta MCP `list_issues`.
- Próximo passo sugerido por estado no `status`.

**Não inclui**
- Geração de spec (feature 011).

## Comportamento esperado

```gherkin
Funcionalidade: Entrada na pipeline e consulta de tarefas

  Cenário: Tarefa sem a label não entra
    Quando o PO cria "PAG-40" sem a label "issue-pilot"
    Então "PAG-40" não entra na pipeline e nenhum comentário é feito

  Cenário: Label adicionada depois
    Dado "PAG-40" sem a label
    Quando o PO adiciona a label "issue-pilot"
    Então a DoR roda e "PAG-40" entra em "ready" ou "needs_info"

  Cenário: Tarefa completa fica pronta
    Dado o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    Quando o PO cria "PAG-42" do tipo feature, com a label "issue-pilot" e as três seções preenchidas na descrição
    Então "PAG-42" entra na pipeline em "ready"
    E um evento "issue.dor_validated" é gravado

  Cenário: Tarefa incompleta volta ao PO
    Quando o PO cria "PAG-43" do tipo feature sem "Critérios de aceite"
    Então "PAG-43" fica em "needs_info"
    E um comentário no Jira diz "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite."

  Cenário: PO completa a tarefa
    Dado "PAG-43" em "needs_info"
    Quando o PO preenche "Critérios de aceite" no Jira
    Então "PAG-43" vai para "ready"

  Cenário: Tipo sem template
    Dado que não há template para "spike"
    Quando o PO cria "PAG-44" do tipo spike
    Então "PAG-44" fica em "needs_info" com o comentário "Não há template configurado para Spike. Fale com o PO responsável pelos templates."

  Cenário: Listar minhas tarefas com filtros
    Dado bugs e features atribuídos a mim em vários estados
    Quando rodo "/issue-pilot:list --status ready --type bug"
    Então vejo só os bugs em "ready" atribuídos a mim, com chave, título, tipo, prioridade e estado

  Cenário: Lista vazia
    Quando rodo "/issue-pilot:list" sem tarefas atribuídas
    Então vejo "Nenhuma tarefa atribuída a você nos projetos a que você tem acesso."

  Cenário: Filtro inválido
    Quando rodo "/issue-pilot:list --status pronto"
    Então vejo "Estado inválido: pronto. Use um destes: needs_info, ready, spec_generating, ..."

  Cenário: Ver tarefa
    Quando rodo "/issue-pilot:show --id PAG-42"
    Então vejo a tarefa, a spec atual (se houver), o histórico de feedback e o estado

  Cenário: Status e próximo passo
    Dado "PAG-42" em "spec_review"
    Quando rodo "/issue-pilot:status --id PAG-42"
    Então vejo "Estado: spec_review (checkpoint 1). Próximo passo: revise a spec e rode /issue-pilot:approve --id PAG-42 ou /issue-pilot:feedback --id PAG-42 \"...\"."

  Cenário: Tarefa editada depois da spec
    Dado "PAG-42" em "spec_review" com a v1
    Quando o PO edita a descrição no Jira
    Então o estado não muda
    E o "/issue-pilot:status --id PAG-42" mostra "A tarefa foi alterada no Jira depois da spec v1. Considere regenerar com /issue-pilot:spec."

  Cenário: Tarefa sem acesso
    Quando rodo "/issue-pilot:show --id FIN-7" de um projeto a que não tenho acesso
    Então vejo "Tarefa não encontrada."
```

## Interface

- **Telas/mockups:** nenhuma (saída do CLI)
- **Endpoints (do contrato):** `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status`, `POST /issues/{issueKey}/dor-validation`
- **Entidades afetadas:** `Issue`, `IssueTemplate` e `CompanyProfile` (leitura), `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Comentário DoR | Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: {campos}. |
| Comentário sem template | Não há template configurado para {tipo}. Fale com o PO responsável pelos templates. |
| Lista vazia | Nenhuma tarefa atribuída a você nos projetos a que você tem acesso. |
| Filtro inválido | Estado inválido: {valor}. Use um destes: {estados}. |
| Não encontrada | Tarefa não encontrada. |
| Alterada após spec | A tarefa foi alterada no Jira depois da spec v{n}. Considere regenerar com /issue-pilot:spec. |
| Próximo passo — ready | Rode /issue-pilot:spec --id {key}. |
| Próximo passo — spec_review | Revise a spec e rode /issue-pilot:approve --id {key} ou /issue-pilot:feedback --id {key} "...". |
| Próximo passo — spec_approved | Rode /issue-pilot:dev --id {key}. |
| Próximo passo — impl_review | Revise a implementação e rode /issue-pilot:approve --id {key} ou /issue-pilot:feedback --id {key} "...". |
| Próximo passo — pr_draft | Confira o PR {url} e rode /issue-pilot:approve --id {key}. |
| Próximo passo — escalated | Veja o relatório dos gates e rode /issue-pilot:dev --id {key}. |

## Decisões registradas

- Q1: entram só tarefas de projeto Jira mapeado com a label `issue-pilot`; a DoR roda por webhook (criação/edição) e no `/issue-pilot:list`.
- Q9: vínculo por e-mail; fallback manual pelo Admin (feature 001).
- O template é lido das seções `##` da descrição (feature 004).
- A DoR só checa a presença e o preenchimento das seções obrigatórias (sem IA).
- Tarefa editada no Jira em `needs_info`/`ready` é revalidada; depois disso o estado não muda, `externallyUpdatedSinceSpec` fica verdadeiro e o `/issue-pilot:status` avisa.
- Remover a label `issue-pilot` de uma tarefa em andamento não a tira da pipeline (registra evento).
- Deixado pronto pela 007 (2026-12-08): `list_issues` e `get_issue_context` estão registradas no MCP server (`apps/mcp-server/src/tools/pending.ts`) e respondem "Esta ferramenta ainda não está disponível nesta versão do plugin." depois da verificação comum; a implementação entra aqui, tirando-as de `pending.ts`. O cenário "MCP server aplica o tenant do token" de `RF-011-login-cli.feature` (com `list_issues`) está com `@depende-010 @fixme` e os steps como pendentes em `steps/cli.steps.ts`: passa a valer nesta feature. A API aceita o token de CLI em qualquer rota (mesmo `UserAuth` do console, com `auth.via`, `auth.cliTokenId` e `auth.agent`); para o ator do evento, `actorOf(auth)` em `apps/api/src/common/guards/actor.ts`.
- Deixado pronto pela 008 (2026-12-08): `ConfigHealthService` é exportado pelo módulo `config-health` da API; `blockingChecks(tenantId, repositoryId, { pluginVersion })` devolve os itens bloqueantes pendentes do repositório e `assertNoBlocking` recusa com 422 `CONFIG_INCOMPLETE` (corpo com `blocking`, schema `ConfigIncomplete` do contrato). Nenhuma das duas confere permissão: quem chama já autorizou a ação. O MCP server já traduz `CONFIG_INCOMPLETE` para o texto da spec 008 (`apps/mcp-server/src/messages.ts`) e manda a versão do plugin em `pluginVersion` só no `get_config_health`. A checagem `issue_templates.definition_of_ready` da saúde só confere se a DoR está configurada (perfil da empresa ou campo obrigatório em template); a avaliação da DoR por tarefa é desta feature.
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. A importação grava com `issuesRepo.insertIssue` (a sincronização nasce `pending`). `POST /webhooks/jira` (URL única, ADR-0012) já verifica assinatura, acha o tenant pelo site e pelo webhook, cuida da idempotência e enfileira `webhook.process`; hoje `JiraWebhookHandler.toDomainEvents` só emite `issue.status_changed`/`issue.labels_changed` e o resto fica `ignored`: os eventos de tarefa criada, editada e atribuída entram aqui (no handler e em `apps/worker/src/workflow/webhook-events.ts`). O texto "O status no Jira ainda está sendo atualizado." é do `/issue-pilot:status` desta feature (`Issue.externalSyncStatus === "pending"`). `toIssue` (`apps/api/src/modules/workflow/mappers.ts`) recebe o responsável já lido (`assignee`, objeto `User` sem os papéis; nulo sem responsável): a listagem lê os responsáveis de uma vez, sem uma consulta por tarefa. Comentários ao PO usam `WorkflowQueue.enqueueComment` (o texto só vive no job; rejeita se a fila estiver fora). **Cuidado com `updated_at` (revisão de 2026-12-10):** a varredura `issues.sync.sweep` acha as sincronizações paradas pela função `issues_pending_sync(before)`, que compara `issues.updated_at` (`external_sync_status = 'pending'` e `updated_at` há mais de 15 minutos). Se a importação ou a edição vinda do Jira desta feature atualizar `updated_at` (título, responsável, campos da DoR), cada edição adia a varredura daquela tarefa. Ao tocar em `updated_at` fora da sincronização, troque o critério da função por uma coluna própria (ex. `external_sync_requested_at`, gravada por `applyTransition`, `markSyncPending` e `requeueFailedSync`), com migração e down.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
