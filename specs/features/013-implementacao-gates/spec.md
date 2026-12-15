# Feature 013 — Implementação incremental, quality gates e checkpoint 2

- **Requisitos do PRD:** RF-021, RF-022 (e a revisão do CP2)
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Com `/issue-pilot:dev --id`, o agente `implementer` executa o plano tarefa por tarefa numa branch dedicada (só `pending` e `invalidated` nas execuções seguintes). Depois os quality gates rodam como subagentes; uma falha leva a correção automática até o limite do tenant, e estourado o limite a tarefa fica `escalated` com relatório. Com todos os gates bloqueantes passando, a tarefa chega ao CP2 (`impl_review`) com o relatório.

## Escopo

**Inclui**
- Comando `plugin/commands/dev.md`; agentes `implementer`, `test-runner`, `code-reviewer`, `security-auditor`, `acceptance-verifier` em `plugin/agents/`; skills `implementar` e `revisar`.
- Branch dedicada segundo a convenção do perfil do projeto (padrão `feat/{issueKey}-{slug}`).
- Execução incremental: só `pending`; as `invalidated` são revertidas/refeitas; as `done` não são tocadas, salvo exigência explícita do delta.
- `PATCH /issues/{key}/plan-tasks/{code}` ao concluir cada tarefa (com commit).
- Gates em ordem: `test-runner` → (`code-reviewer`, `security-auditor`) → `acceptance-verifier` (último).
- `record_gate_result` por gate; o servidor decide `impl_review`, `implementing` (nova iteração) ou `escalated`.
- Relatório do CP2: resultado de todos os gates, mapa AC → evidência, tarefas executadas.
- Hook `PreToolUse` do plugin que bloqueia `git push` da branch da tarefa e abertura de PR sem gates aprovados na iteração atual.

**Não inclui**
- Abertura do PR (feature 014), mesmo sendo disparada pelo `approve` do CP2.
- Agente `code-quality` (fora do MVP).

## Comportamento esperado

```gherkin
Funcionalidade: Implementação e quality gates

  Cenário: Primeira implementação
    Dado "PAG-42" em "spec_approved" com T-1, T-2 e T-3 "pending"
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então a branch "feat/PAG-42-reprocessamento" é criada
    E T-1, T-2 e T-3 são implementadas em ordem, cada uma marcada "done" com o commit
    E a tarefa vai para "quality_check"

  Cenário: Implementar só o delta
    Dado a spec v3 com T-1 "done", T-2 "invalidated" e T-4 "pending"
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então a IA reverte/refaz T-2, implementa T-4 e não altera os arquivos de T-1

  Cenário: Todos os gates passam
    Quando os gates rodam na iteração 1 e todos os bloqueantes passam
    Então a tarefa vai para "impl_review"
    E vejo o relatório: testes, revisão, segurança e cada AC com sua evidência
    E vejo "Implementação pronta para revisão (checkpoint 2). Aprove com /issue-pilot:approve --id PAG-42 ou envie feedback."

  Cenário: Gate falha e é corrigido
    Dado que o test-runner falhou na iteração 1
    Quando o servidor registra a falha
    Então a tarefa volta a "implementing", a IA corrige e os gates rodam na iteração 2

  Cenário: Achado não crítico do code-reviewer
    Dado que o code-reviewer só tem achados "minor"
    Então o gate passa e os achados vão para o relatório

  Cenário: Achado crítico do code-reviewer
    Dado um achado "critical" (código fere o CLAUDE.md do projeto)
    Então o gate falha e a IA corrige na próxima iteração

  Cenário: AC sem evidência
    Dado que o acceptance-verifier não encontra teste nem código para AC-3
    Então o gate falha com "AC-3 sem evidência"

  Cenário: Limite estourado
    Dado o limite de 3 iterações do tenant
    Quando o security-auditor falha na iteração 3
    Então a tarefa vai para "escalated"
    E um comentário no Jira e o /issue-pilot:status mostram o que falhou em cada iteração e por quê
    E vejo "Os quality gates falharam 3 vezes. A tarefa foi escalada para você."

  Cenário: Retomar após escalada
    Dado "PAG-42" em "escalated"
    Quando ajusto o ambiente e rodo "/issue-pilot:dev --id PAG-42"
    Então a tarefa vai para "implementing" com o contador de iterações zerado

  Cenário: Estado errado
    Dado "PAG-42" em "spec_review"
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então vejo "A implementação só pode rodar nos estados spec_approved, implementing ou escalated."

  Cenário: Hook bloqueia push sem gates
    Dado "PAG-42" em "implementing" na iteração 2
    Quando o agente tenta "git push" da branch da tarefa
    Então o hook bloqueia com "Push bloqueado: os quality gates da iteração 2 ainda não passaram."

  Cenário: Ferramenta de segurança ausente
    Dado que o gitleaks não está instalado
    Quando o security-auditor roda
    Então o gate termina com "error" e o relatório diz "Instale o gitleaks para rodar a verificação de segredos: {link}"

  Cenário: Feedback aceito no CP2 gera delta
    Dado "PAG-42" em "impl_review"
    Quando um feedback é aceito (feature 012)
    Então a tarefa vai para "implementing" e o próximo /issue-pilot:dev executa só o delta
```

## Interface

- **Telas/mockups:** nenhuma (CLI)
- **Endpoints (do contrato):** `GET /issues/{issueKey}/context`, `PATCH /issues/{issueKey}/plan-tasks/{code}`, `GET|POST /issues/{issueKey}/gate-runs`, `POST /issues/{issueKey}/transitions`, `GET /issues/{issueKey}/status`
- **Entidades afetadas:** `Issue` (`gate_iteration`, `branch_name`), `PlanTask`, `GateRun`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Início | Implementando {n} tarefa(s) do plano na branch {branch}. |
| Tarefa concluída | {code} concluída ({commit}). |
| Gates rodando | Rodando quality gates (iteração {i} de {limite})... |
| Pronto para CP2 | Implementação pronta para revisão (checkpoint 2). Aprove com /issue-pilot:approve --id {key} ou envie feedback. |
| Gate falhou | {gate} falhou: {resumo}. Corrigindo (iteração {i} de {limite}). |
| Escalada | Os quality gates falharam {limite} vezes. A tarefa foi escalada para você. Veja o relatório com /issue-pilot:status --id {key}. |
| Estado errado | A implementação só pode rodar nos estados spec_approved, implementing ou escalated. |
| Push bloqueado | Push bloqueado: os quality gates da iteração {i} ainda não passaram. |
| Ferramenta ausente | Instale o {ferramenta} para rodar a verificação de {tipo}: {link} |

## Decisões registradas

- D8: limite padrão de 3 iterações (1–10 por tenant); bloqueantes: test-runner, code-reviewer (achado critical), security-auditor, acceptance-verifier.
- Q11: hook `PreToolUse` do plugin bloqueia `git push` da branch da tarefa e a abertura de PR enquanto os gates bloqueantes da iteração atual não passaram; commits locais são livres.
- `security-auditor`: gitleaks (segredos) + osv-scanner (dependências) + revisão SAST pelo agente; Semgrep se estiver instalado. Ferramenta ausente → gate `error` com instrução de instalação.
- O backend confia nos resultados de gate (ADR-0002), mas grava o commit avaliado e só abre o PR se o head da branch for esse commit.
- Push da branch só na abertura do PR (feature 014).
- Deixado pronto pela 007 (2026-12-08): `record_gate_result` está registrada no MCP server como ferramenta de pipeline (exige `pipeline.execute` no projeto do repositório local) e responde "ainda não está disponível"; a implementação entra aqui. A pasta `plugin/hooks/` existe e está vazia. O limite de 600 requisições por minuto por token de CLI vale para as chamadas dos agentes.
- Deixado pronto pela 008 (2026-12-08): `ConfigHealthService.assertNoBlocking(tenantId, repositoryId, { pluginVersion })` (módulo `config-health`, exportado) recusa com 422 `CONFIG_INCOMPLETE` quando o repositório tem pendência bloqueante; o `/issue-pilot:dev` chama a mesma verificação que o `spec` (011). O perfil efetivo do repositório (comandos de teste, lint, typecheck e build) já entra na saúde; no plugin, a checagem local `project_profile.commands_executable` só procura o executável no PATH e **nunca roda** o comando (`apps/mcp-server/src/local-checks.ts`): executar os comandos é dos gates desta feature.
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. As transições de `quality_check` são do ator `system`: saem do resultado dos gates, no servidor. **A fechar aqui:** a rota genérica aceita `implementing → quality_check` do agente `implementer`; se o `record_gate_result` passar a fazer essa transição, ela sai da rota. O header `X-Issue-Pilot-Agent` é autodeclarado (revisão de 2026-12-10): hoje qualquer dev com token de CLI consegue mandar `implementer` e levar a tarefa a `quality_check`. Os gates continuam barrando a saída de `quality_check` (só o ator `system` sai dali), mas a decisão sobre essa transição precisa considerar isso. `gate_iteration` zera ao entrar em `implementing` vindo de `spec_approved`, `impl_review` ou `in_code_review`; em `escalated → implementing` ele **não** zera (decisão desta feature).
- Deixado pronto pela 010 (2026-12-10): as tarefas entram na pipeline pelo worker (`apps/worker/src/workflow/issue-intake.ts`, ADR-0013), em `ready` ou `needs_info`, com `issues.dor_result` e `dor_missing_fields`; a decisão é `planIntake` (`packages/domain/src/workflow/intake.ts`). `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status` e `POST /issues/{issueKey}/dor-validation` existem (`IssueQueryService`, módulo `workflow`), com as ferramentas `list_issues`, `get_issue` e `get_issue_status` (`apps/mcp-server/src/tools/issues.ts`) e os comandos `list`, `show` e `status`. A leitura não exige permissão: é limitada aos projetos em que o usuário tem papel. O próximo passo por estado é `issueNextStep` e a linha do status é `issueStatusLine`, em `packages/contracts/src/issues.ts`; **a preencher aqui:** `IssueStatus.pendingGates` e `lastGateRuns` (hoje sempre `[]`; no Zod são listas sem schema) e o relatório dos gates que o próximo passo de `escalated` cita. `gateIteration` e `gateIterationLimit` já saem no status. `IssueStatus.blockingHealthChecks` só informa; quem recusa com 422 é o `dev` desta feature.
- Deixado pronto pela 011 (2026-12-11): `GET /issues/{issueKey}/context?repositoryId=&pluginVersion=` (`SpecContextService`) já chama `ConfigHealthService.assertNoBlocking` (422) e devolve o perfil efetivo do repositório em `projectProfile`, a spec atual e `pendingDelta` (as tarefas do plano que não estão `done`, inclusive as `invalidated`); serve em qualquer estado da tarefa. A ferramenta `get_issue_context` (de pipeline) manda o repositório local e a versão do plugin. `specs`, `spec_versions` e `plan_tasks` existem (`specsRepo`); `plan_tasks.completed_at` e `completed_commit_sha` esperam a rota `PATCH /issues/{issueKey}/plan-tasks/{code}` desta feature (o `app_user` pode atualizar `plan_tasks`, mas não apagar). O `plan.json` gravado no repositório traz o plano resultante com o status de cada tarefa, escrito pelo servidor. `POST /issues/{issueKey}/approvals` só aceita `checkpoint: plan` (`approvalInputSchema`, no Zod; `SpecsService.approve`): o CP2 entra aqui, e a transição `impl_review → pr_draft` sai da rota genérica (`hasDedicatedRoute` em `state-machine.ts`). A ferramenta `approve_checkpoint` decide pelo estado e hoje só trata `spec_review`. Os arquivos `.issue-pilot/specs/<chave>/` são gravados pelo `save_spec` e ainda não entram em commit nenhum: a branch e os commits da tarefa são desta feature.
- Deixado pronto pela 012 (2026-12-14): o cenário "Feedback aceito no CP2 gera delta" tem o lado do servidor pronto. Em `impl_review`, `POST /issues/{issueKey}/feedback` aceito grava o feedback e o comentário **sem transicionar**; quem leva a tarefa a `implementing` é o `save_spec` com o `feedbackId` (ADR-0015), que grava a versão do delta na mesma transação e zera `gate_iteration`. `impl_review → implementing` saiu da rota genérica (`hasDedicatedRoute`). `specs.approved_version` não muda no CP2: a versão atual fica à frente da aprovada, e o `dev` desta feature segue a versão **atual** (`pendingDelta` do contexto traz as tarefas `pending` e `invalidated`). O contexto também traz `pendingFeedback` (feedbacks liberados e ainda sem versão): o `/issue-pilot:dev` não os aplica, mas pode avisar o dev. O enum `checkpoint` existe no banco (migração `0019_feedback`). `feedbacks.source = reviewer` e `checkpoint = pull_request` existem no schema, sem uso até a 014.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
