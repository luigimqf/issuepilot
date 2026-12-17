# Feature 014 — PR draft, checkpoint 3, revisão de terceiro e merge

- **Requisitos do PRD:** RF-023, RF-024
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Ao aprovar o CP2, a IA abre o PR como draft no GitHub, com título, descrição e checklist gerados da spec, o resultado dos gates e o link da tarefa. No CP3 o dev confere o PR e o marca pronto para revisão. Webhooks do GitHub levam a tarefa a `done` no merge, ou de volta a `implementing` quando o revisor pede mudanças.

## Escopo

**Inclui**
- Caso CP2 do `approve`: push da branch, `open_pull_request` (draft), `impl_review → pr_draft`.
- Comando `plugin/commands/pr.md` para nova tentativa quando a abertura falhar.
- Agente `plugin/agents/pr-writer.md` e template `plugin/templates/pr.md.template` (Q10).
- Caso CP3 do `approve`: `markReadyForReview`, `pr_draft → in_code_review`.
- Webhooks do GitHub: PR aprovado (registra), mudanças pedidas (comentários viram feedback de origem `reviewer` + `in_code_review → implementing`), mergeado (`in_code_review → done`), fechado sem merge (`in_code_review → escalated`).
- Reaproveitamento do PR quando a tarefa volta ao CP2 depois de mudanças pedidas.
- Comentário no Jira com o link do PR.

**Não inclui**
- PR fora de draft (D7: sempre draft no MVP).

## Comportamento esperado

```gherkin
Funcionalidade: PR e revisão

  Cenário: Aprovar o CP2 abre o PR draft
    Dado "PAG-42" em "impl_review" com todos os gates bloqueantes aprovados
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a branch é enviada ao GitHub e um PR draft é aberto contra o branch padrão
    E o título segue o padrão de PR da empresa e cita "PAG-42"
    E a descrição tem resumo da spec, checklist dos ACs com evidência, resultado dos gates e link da tarefa
    E a tarefa vai para "pr_draft" e um comentário no Jira traz o link do PR
    E vejo "PR draft aberto: {url}. Confira e rode /issue-pilot:approve --id PAG-42 para pedir revisão."

  Cenário: Falha ao abrir o PR
    Dado que o GitHub recusa a criação do PR
    Quando aprovo o CP2
    Então a tarefa continua em "impl_review"
    E vejo "Não foi possível abrir o PR: {motivo}. Tente de novo com /issue-pilot:pr --id PAG-42."

  Cenário: Nova tentativa com /pr
    Dado o CP2 aprovado e o PR ainda não aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então o PR draft é aberto e a tarefa vai para "pr_draft"

  Cenário: PR já aberto
    Dado "PAG-42" com PR aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então vejo "Esta tarefa já tem um PR: {url}."

  Cenário: CP3 — pronto para revisão
    Dado "PAG-42" em "pr_draft"
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então o PR sai de draft e a tarefa vai para "in_code_review"
    E vejo "PR marcado como pronto para revisão."

  Cenário: Revisor pede mudanças
    Dado "PAG-42" em "in_code_review"
    Quando o revisor envia uma revisão "Request changes" no GitHub com 2 comentários
    Então os comentários viram um feedback de origem "reviewer", validado no servidor
    E, aceito, a spec ganha uma nova versão com o delta e a tarefa vai para "implementing"
    E o evento registra o revisor e o link da revisão

  Cenário: Comentário do revisor fere regra
    Dado uma revisão pedindo "logar o payload completo, com CPF"
    Quando o feedback do revisor é validado
    Então ele é recusado citando a regra, e a tarefa vai para "implementing" sem delta
    E o /issue-pilot:status mostra "O pedido do revisor {login} conflita com a regra \"{regra}\" (v{n}). Responda ao revisor no PR."

  Cenário: Reaproveitar o PR após mudanças
    Dado "PAG-42" com PR aberto, de volta em "impl_review" depois das correções
    Quando aprovo o CP2
    Então a branch é enviada, o mesmo PR volta a draft com a descrição atualizada e a tarefa vai para "pr_draft"

  Cenário: PR fechado sem merge
    Dado "PAG-42" em "in_code_review"
    Quando o PR é fechado sem merge
    Então a tarefa vai para "escalated" com o motivo "PR fechado sem merge"

  Cenário: Merge conclui a tarefa
    Dado "PAG-42" em "in_code_review"
    Quando o PR é mergeado
    Então a tarefa vai para "done" e o status mapeado de "done" é aplicado no Jira

  Cenário: Aprovação do revisor
    Quando o revisor aprova o PR
    Então o PR fica "approved" e a tarefa continua em "in_code_review" até o merge
```

## Interface

- **Telas/mockups:** nenhuma (CLI + GitHub)
- **Endpoints (do contrato):** `POST /issues/{issueKey}/approvals`, `GET|POST /issues/{issueKey}/pull-request`, `POST /webhooks/github`, `POST /issues/{issueKey}/comments`
- **Entidades afetadas:** `PullRequest`, `Issue`, `DomainEvent`, `WebhookDelivery`

## Textos da interface

| Onde | Texto |
|---|---|
| PR aberto | PR draft aberto: {url}. Confira e rode /issue-pilot:approve --id {key} para pedir revisão. |
| Falha | Não foi possível abrir o PR: {motivo}. Tente de novo com /issue-pilot:pr --id {key}. |
| Já existe | Esta tarefa já tem um PR: {url}. |
| CP3 | PR marcado como pronto para revisão. |
| Comentário no Jira | PR aberto para revisão: {url} |
| Pedido do revisor recusado | O pedido do revisor {login} conflita com a regra "{regra}" (v{n}). Responda ao revisor no PR. |

## Decisões registradas

- D7: PR sempre draft no MVP.
- D10: comentários de uma revisão "Request changes" viram um feedback de origem `reviewer` (checkpoint `pull_request`), validado no servidor; aceito, gera delta e a tarefa vai para `implementing`; recusado por regra, aparece no `/issue-pilot:status` para o dev.
- Q10: `pr-writer` entra no MVP.
- PR fechado sem merge: `in_code_review → escalated` com o motivo.
- O revisor terceiro não precisa ser usuário do Issue-Pilot.
- Depois de mudanças pedidas, o fluxo passa de novo por gates, CP2 e CP3; o `approve` do CP2 reaproveita o PR existente (push na mesma branch, PR volta a draft).
- Deixado pronto pela 007 (2026-12-08): `open_pull_request` está registrada no MCP server como ferramenta de pipeline e responde "ainda não está disponível"; a implementação entra aqui. O repositório local já é resolvido para o repositório vinculado (`RepositoryLink` em `apps/mcp-server/src/session.ts`).
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. `POST /webhooks/github` grava como `ignored` os eventos de PR de instalação conhecida e desconecta a integração em `installation.deleted`; o push continua processado na API, sem fila. Os eventos de PR entram em `GithubWebhookHandler.toDomainEvents(payload, eventType)` e em `GithubWebhooksService`; as transições de `in_code_review` são do ator `webhook`. **A fechar aqui:** a rota genérica aceita `impl_review → pr_draft` e `pr_draft → in_code_review` do dev; quando a aprovação do CP2 e do CP3 abrir e marcar o PR, elas saem da rota.
- Deixado pronto pela 010 (2026-12-10): as tarefas entram na pipeline pelo worker (`apps/worker/src/workflow/issue-intake.ts`, ADR-0013), em `ready` ou `needs_info`, com `issues.dor_result` e `dor_missing_fields`; a decisão é `planIntake` (`packages/domain/src/workflow/intake.ts`). `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status` e `POST /issues/{issueKey}/dor-validation` existem (`IssueQueryService`, módulo `workflow`), com as ferramentas `list_issues`, `get_issue` e `get_issue_status` (`apps/mcp-server/src/tools/issues.ts`) e os comandos `list`, `show` e `status`. A leitura não exige permissão: é limitada aos projetos em que o usuário tem papel. O próximo passo por estado é `issueNextStep` e a linha do status é `issueStatusLine`, em `packages/contracts/src/issues.ts`; **a preencher aqui:** `IssueDetail.pullRequest` (hoje sempre `null`), a linha "Pull request: ainda não aberto." do `get_issue` e o endereço do PR no próximo passo de `pr_draft` e `in_code_review`: `issueNextStep(issue, { pullRequestUrl })` já aceita o endereço, e `IssueQueryService.status` ainda não o passa (sem ele, os textos saem sem o endereço).
- Deixado pronto pela 011 (2026-12-11): `POST /issues/{issueKey}/approvals` existe só com `checkpoint: plan` (`SpecsService.approve`, `approvalInputSchema`); o CP3 (`pr_draft → in_code_review`) entra aqui, e a transição sai da rota genérica (`hasDedicatedRoute`). A ferramenta `approve_checkpoint` decide o que fazer pelo estado da tarefa. Os arquivos da spec ficam em `.issue-pilot/specs/<chave>/spec.md` e `plan.json` (gravados pelo `save_spec`) e entram no PR da tarefa; `specs.approved_version` diz qual versão foi aprovada no CP1.
- Deixado pronto pela 012 (2026-12-14): a tabela `feedbacks` existe (migração `0019_feedback`), com `source` (`developer`/`reviewer`), `reviewer_login`, `author_user_id` nulo para o revisor e `checkpoint = pull_request`. Nada do feedback do revisor foi implementado: o envio (`FeedbackService.submit`) só aceita o dev em `spec_review` ou `impl_review`, e as funções de aplicação (`feedbackApplications`, `planSpecSave`) tratam `pull_request` como não aplicável. O histórico (`GET /issues/{issueKey}/feedback`, `IssueDetail.feedback`, `get_issue`) já mostra qualquer feedback gravado. O julgamento de um texto de feedback é `checkFeedbackConflict` (`packages/rules`), pedido pelo job `rule_conflict.check` com `subject: feedback`.
- Deixado pronto pela 013 (2026-12-16): a aprovação do checkpoint 2 é inteira desta feature (spec 013, P5). `impl_review → pr_draft` já saiu da rota genérica (`hasDedicatedRoute`) e hoje ninguém a faz; `approve_checkpoint` em `impl_review` responde que ainda não está disponível (`GATE_MESSAGES.checkpoint2Unavailable`, a tirar aqui), e `approvalInputSchema` só aceita `plan`. O commit aprovado é o dos quatro `gate_runs` da última iteração do ciclo atual: `gateRunsOfRound` (`packages/domain/src/gates/decision.ts`) sobre `gateRunsRepo.listGateRuns(tx, issueId, { cycle: issue.gateCycle })`; é com ele que o head da branch precisa bater antes de abrir o PR. `issues.branch_name` está gravada. O relatório para a descrição do PR é `gateReportLines` (contracts), só com referências, sem código. O hook (`apps/mcp-server/src/hook/decide.ts`) libera o push em `impl_review`, `pr_draft`, `in_code_review` e `done`; a `open_pull_request` roda no MCP server e não passa por ele. `in_code_review → implementing` já zera a iteração e abre um ciclo novo. A branch ainda não foi enviada quando o `approve` roda: o push é daqui. O 0.7.0 do plugin não deve ser publicado antes desta feature: em `impl_review` o dev só consegue dar feedback.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
