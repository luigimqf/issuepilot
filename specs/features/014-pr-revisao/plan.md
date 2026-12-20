# Plano técnico — Feature 014

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-18, com as decisões P1 a P7 do mesmo dia). Plano aprovado por Luigi em 2026-12-18, com a ADR-0018, os nove textos de apoio e as seis decisões de margem.

## Resumo da abordagem

São quatro peças, cada uma do lado em que já mora o que ela precisa:

1. **Aprovação do CP2 e abertura do PR (plugin + API).** A aprovação e a abertura são dois passos, porque o cenário "Falha ao abrir o PR" deixa a tarefa em `impl_review` com o CP2 aprovado. `approve_checkpoint` registra a aprovação (`POST /approvals`, sem transição). O comando então delega ao `pr-writer`, que escreve título e resumo e chama `open_pull_request`. A ferramenta envia a branch (`git push`), monta a descrição a partir do template e chama `POST /pull-request`. O servidor confere o head da branch no GitHub contra o commit dos gates, abre (ou reaproveita) o PR draft e só então faz `impl_review → pr_draft`. O `/issue-pilot:pr` repete só o segundo passo.
2. **CP3 (API).** `POST /approvals` com `pull_request`: confere o head de novo (P6), marca o PR como pronto no GitHub e faz `pr_draft → in_code_review`.
3. **Eventos do PR (API recebe, worker decide).** O webhook do GitHub precisa responder em segundos e a revisão com mudanças pedidas exige ler o GitHub e julgar com a IA. Por isso a API só verifica, acha o PR, grava a entrega e enfileira `webhook.process` (como no Jira); o worker faz as transições de `webhook`, lê a revisão e julga o feedback do revisor com o motor da 012.
4. **Delta do revisor (plugin, P1).** O feedback aceito fica pendente de aplicação em `implementing`; o `/issue-pilot:dev` o aplica com o `spec-writer` (`save_spec` com `feedbackId`, sem transição) antes de implementar.

Sem tela nova e sem dependência nova: `apps/web` e `packages/ai` não mudam.

## Conceitos que o plano fixa

- **CP2 aprovado.** Coluna nova `issues.impl_approved_gate_cycle`: a aprovação grava o `gate_cycle` atual. Vale enquanto for igual a `gate_cycle`; toda volta a `implementing` abre ciclo novo e a invalida sozinha, sem zerar nada.
- **Commit aprovado.** O dos quatro `gate_runs` da última iteração do ciclo atual (`gateRunsOfRound`). É o que o servidor compara com `GitProvider.getBranchHead` na abertura do PR e no CP3.
- **Descrição do PR.** O modelo escreve só o título e o resumo. A ferramenta monta o resto sem modelo: checklist dos ACs com a evidência do `acceptance_verifier`, relatório dos gates (`gateReportLines`) e link da tarefa. O servidor exige a chave da tarefa no título e passa `redactSecrets` no título e no corpo; não grava nenhum dos dois.
- **Uma linha de PR por tarefa.** PR fechado é substituído na mesma linha pelo PR novo (P4c).
- **Revisão que não virou feedback** (P5, ou julgamento que falhou em todas as tentativas): fica em `pull_requests.pending_review_login`/`pending_review_url` e some quando a tarefa volta a `pr_draft`.

## Mudanças de contrato (entram antes do código, na Fase A)

### `contracts/openapi.yaml`

1. `POST /issues/{issueKey}/approvals` (`approveCheckpoint`): aceita os três checkpoints; checkpoint que não é o do estado → 409 `INVALID_TRANSITION`.
   - `implementation`: exige `impl_review` e a versão atual; 409 `CONFLICT` com feedback liberado sem versão (P7); grava a aprovação e o `checkpoint.approved`, **sem transição**; repetir devolve 200.
   - `pull_request`: exige `pr_draft` e PR aberto; 409 `CONFLICT` se o head não é o commit aprovado (P6); 424 se o GitHub recusar; `pr_draft → in_code_review`.
2. `GET /issues/{issueKey}/pull-request/context` (`getPullRequestContext`, novo, `pipeline.execute`): o que o `pr-writer` e a ferramenta precisam, sem ler o Jira e sem IA: `approved`, `approvedCommitSha`, `branchName`, `baseBranch`, repositório, `prStandard` (empresa) e `prConvention` (perfil efetivo), título e link da tarefa, versão e critérios da spec, `gateRuns` da rodada e `pullRequest` (ou nulo).
3. `POST /issues/{issueKey}/pull-request` (`openPullRequest`): 201 PR novo; **200 PR reaproveitado** (novo). 400 título sem a chave; 409 `CONFLICT` sem CP2 aprovado, com `headBranch` diferente da branch da tarefa ou com head diferente do commit aprovado; 409 `INVALID_TRANSITION` fora de `impl_review`; 424 GitHub; 503 fila do comentário. `PullRequestInput`: `title` e `body` com `minLength: 1`.
4. `GET /issues/{issueKey}/pull-request`: mesmo acesso de `getIssue`; 404 sem PR.
5. `PullRequest`: campos novos `repositoryId`, `pendingReview` (`{ login, url }` ou nulo), `createdAt`, `updatedAt`.
6. `IssueDetail.pullRequest` e `getIssue`: saem as notas "nulo até a 014".
7. `POST /issues/{issueKey}/transitions`: `pr_draft → in_code_review` passa a 403 (rota própria); `implementing → quality_check` ganha o 409 `CONFLICT` do delta do revisor pendente (P1).
8. `POST /issues/{issueKey}/spec/versions`: com `feedbackId` de feedback `pull_request`, aceito em `implementing`, sem transição (P1).
9. `PendingFeedback` e `Feedback`: `source` e `reviewerLogin` em `PendingFeedback`; `Feedback` ganha `reviewUrl` (nulo no dev).
10. `POST /webhooks/github`: descrição com os eventos `pull_request` (`closed`, `reopened`) e `pull_request_review` (`submitted`) de PR conhecido: 202, entrega `received` e job; fila fora → `failed` (`queue`); PR desconhecido → `ignored`.
11. ~~`POST /overrides` (pedido): feedback do revisor → 404.~~ **Corrigido na execução:** o código da 012 já responde 409 ("Só um feedback recusado por conflito aceita pedido de override."), e ficou assim; nada mudou no contrato.

### `contracts/modelo-de-dados.md`

1. `pull_requests` (tabela nova, migração `0022_pull_requests`): os campos do modelo, mais `pending_review_login` e `pending_review_url`; único `(tenant_id, issue_id)` e `(tenant_id, repository_id, number)`; `tenant_id` + RLS com `nullif(current_setting('app.tenant_id', true), '')::uuid`; FKs compostas com `tenant_id`; sem `DELETE` para o `app_user`.
2. Enum `pull_request_state` criado na mesma migração.
3. `issues.impl_approved_gate_cycle` (int, nulo).
4. `feedbacks.external_review_id` e `external_review_url` (text, nulos), com único parcial `(tenant_id, issue_id, external_review_id)`: a mesma revisão nunca vira dois feedbacks.
5. `domain_events`: `pull_request.opened`, `pull_request.reused`, `pull_request.ready_for_review`, `pull_request.review_submitted` (revisor, link, `state`), `pull_request.merged`, `pull_request.closed`, `pull_request.reopened`; `checkpoint.approved` com `implementation` (mais `commitSha`) e `pull_request`; `feedback.submitted` do revisor com ator `webhook`, `reviewerLogin` e `reviewUrl`; `issue.transitioned` com os `trigger` `pull_request` e `review`, e `reason` (`pr_closed_unmerged`, `merged_outside_review`); `issue.comment_requested` com `reason: pull_request`. Nunca o texto da revisão.
6. Regras de integridade: a conferência do head também no CP3; feedback `pull_request` aplicável em `implementing`.

### `specs/glossario.md` e `specs/product.md`

- Glossário: seis transições novas do ator `webhook` para `done` (P4a), de `pr_draft`, `implementing`, `quality_check`, `impl_review`, `escalated` e `needs_info`: **25 → 31**. `in_code_review → implementing` passa a dizer que o delta nasce no próximo `dev`.
- PRD, RF-024: o cenário "Revisor pede mudanças" com a redação de P1.

### `specs/adr/0018-pr-e-revisao-de-terceiro.md` (novo)

Registra: aprovação do CP2 separada da abertura; descrição montada pela ferramenta; eventos de PR decididos no worker; feedback do revisor aplicado pelo dev (estende a ADR-0015); o que o revisor não tem (`--justify`, override, mudança de escopo).

## Mudanças por camada

| Camada | O que muda | Arquivos |
|---|---|---|
| contracts | Schemas `pullRequestSchema`, `pullRequestInputSchema`, `pullRequestContextSchema`; `approvalInputSchema` com os três checkpoints; `issueDetailSchema.pullRequest`; `PR_MESSAGES` (textos da spec e de apoio); `pullRequestBody` (montagem da descrição, pura); avisos do revisor em `feedbackStatusNotices`; sai `GATE_MESSAGES.checkpoint2Unavailable` | `packages/contracts/src/{pull-requests.ts (novo),specs.ts,issues.ts,feedback.ts,gates.ts,index.ts}` |
| domain | 6 transições novas; `pr_draft → in_code_review` em `hasDedicatedRoute`; `decideImplementationApproval` e `decidePullRequestApproval`; `decidePullRequestEvent` (o que cada evento faz em cada estado); `decideReviewerFeedback` (P2, P3); `FeedbackCheckpoint` com `pull_request`, `isFeedbackPendingApplication` e `planSpecSave` para `implementing`; `reviewFeedbackBody` (junta corpo e comentários, limite de 10 000) | `packages/domain/src/{workflow/state-machine.ts,specs/approval.ts,pull-requests/decision.ts (novo),feedback/decision.ts,index.ts}` |
| db | Migração `0022_pull_requests` + `down/0022_pull_requests.sql`; schema e `pullRequestsRepo`; `issuesRepo.approveImplementation`; `feedbacksRepo` com os campos da revisão; `pull_requests` em `NO_DELETE_TABLES` | `packages/db/src/{schema/pull-requests.ts,repositories/pull-requests.ts}`, `schema/{issues,feedback}.ts`, `repositories/{issues,feedbacks}.ts`, `tests/isolation.test.ts` |
| integrations | `GitProvider`: `findOpenPullRequest(repo, head)`, `getPullRequest`, `updatePullRequest`, `convertToDraft`, `getReview(repo, number, reviewId)`; adapter do GitHub (REST + GraphQL `convertPullRequestToDraft`); `GithubWebhookHandler.toDomainEvents` para `pull_request` e `pull_request_review` (só ids, login, link e hora); fake com PRs, revisões, recusa de abertura e heads de branch, mais `FakeGithubSharedStore` em `INTEGRATIONS_FAKE_DIR` | `packages/integrations/src/{git/git-provider.ts,github/github-git-provider.ts,github/github-webhook-handler.ts,fake/fake-integrations.ts,fake/fake-github-shared-store.ts (novo)}` |
| api | Módulo novo `pull-requests` (controller, `PullRequestsService`: contexto, abrir/reaproveitar, ler); `SpecsService.approve` delega CP2 e CP3; `GithubWebhooksService` enfileira eventos de PR; `IssueQueryService` preenche `pullRequest`, o endereço no próximo passo e os avisos; `WorkflowService` recusa `→ quality_check` com delta do revisor pendente; `SpecsService.save` aceita o feedback do revisor em `implementing`; `presenter` do feedback | `apps/api/src/modules/pull-requests/*` (novo), `specs/specs.service.ts`, `projects/github-webhooks.service.ts`, `workflow/{issue-query,workflow}.service.ts`, `feedback/presenter.ts`, `app.module.ts` |
| worker | `webhook.process` com `provider: github` → `pull-request-events.ts`: merge, fechamento, reabertura, aprovação e mudanças pedidas (lê a revisão, julga com `checkFeedbackConflict`, grava feedback e transição numa transação com a tarefa travada) | `apps/worker/src/workflow/{pull-request-events.ts (novo),webhook-events.ts,tracker.ts}`, `main.ts` |
| mcp-server | `tools/pull-requests.ts`: `get_pull_request_context` e `open_pull_request` (sai de `pending.ts`, que deixa de existir); `approve_checkpoint` trata `impl_review` e `pr_draft`; `GitWorkspace.push`; `get_issue` mostra o PR; `start_implementation` avisa do feedback do revisor pendente; versão 0.8.0 | `apps/mcp-server/src/{tools/pull-requests.ts,tools/specs.ts,tools/issues.ts,tools/implementation.ts,git-workspace.ts,version.ts}` |
| plugin | `commands/pr.md` e `agents/pr-writer.md` (novos), `templates/pr.md.template` (novo); `commands/approve.md` (CP2 delega ao `pr-writer`; CP3); `commands/dev.md` (aplica o feedback do revisor antes de implementar); `README.md`; `plugin.json` 0.8.0 | `plugin/**` |
| web | Nada | — |
| infra / configuração | Nenhuma variável nova. **Manual (Luigi):** assinar os eventos "Pull request" e "Pull request review" no GitHub App | — |

Fronteiras: o domínio continua sem fornecedor; consultas só em `packages/db/src/repositories`; a API não importa `@issue-pilot/ai` nem `@issue-pilot/rules` (o julgamento do revisor roda no worker); o MCP server só importa `@issue-pilot/contracts`.

## Textos de apoio (fora da tabela da spec; a confirmar)

1. CP2 aprovado, antes do PR (só o agente lê): "Checkpoint 2 de {key} aprovado. Abra o PR com o pr-writer."
2. Abrir sem aprovar: "Aprove a implementação antes: /issue-pilot:approve --id {key}."
3. Motivos de "Não foi possível abrir o PR: {motivo}":
   - "a branch {branch} não é a que está aberta nesta pasta";
   - "o commit atual não é o que passou pelos quality gates ({sha})";
   - "o Git recusou o envio da branch";
   - "a branch no GitHub não está no commit que passou pelos quality gates";
   - "o GitHub recusou a operação";
   - "o título precisa citar {key}".
4. Falha no CP3: "Não foi possível marcar o PR como pronto: {motivo}. Tente de novo com /issue-pilot:approve --id {key}."
5. `/issue-pilot:pr` fora de `impl_review` e sem PR: "O PR só pode ser aberto no checkpoint 2 (impl_review)."
6. Motivo da escalada no status: "PR fechado sem merge" (da spec) e, no próximo passo, "Rode /issue-pilot:dev --id {key} para retomar; a aprovação abre um PR novo."
7. PR fechado fora de `in_code_review` (P4b): "O PR {url} foi fechado sem merge. A próxima aprovação do checkpoint 2 abre um PR novo."
8. `→ quality_check` com delta pendente (P1): "O pedido do revisor {login} ainda não virou versão da spec. Rode /issue-pilot:dev --id {key}."
9. `get_issue`: "Pull request: {url} ({estado})."

## Pendências herdadas

| De | Pendência | Como é atendida |
|---|---|---|
| 007 | `open_pull_request` pendente | Implementada em `tools/pull-requests.ts`; `pending.ts` sai, e os testes que a usavam como exemplo de ferramenta pendente são reescritos |
| 009 | Eventos de PR em `toDomainEvents` e `GithubWebhooksService`; transições de `webhook`; `pr_draft → in_code_review` fora da rota genérica | Itens 10 do contrato, worker e `hasDedicatedRoute` |
| 010 | `IssueDetail.pullRequest`, linha do `get_issue`, endereço do PR no próximo passo | `IssueQueryService` e `tools/issues.ts` |
| 011 | CP3 no `approve`; arquivos da spec no PR | CP3 em `SpecsService.approve`; os arquivos já entram no primeiro commit da branch (013) |
| 012 | Feedback `reviewer`/`pull_request` sem uso; `planSpecSave` e `feedbackApplications` | Worker grava; domínio e `save_spec` passam a aplicá-lo em `implementing` |
| 013 | CP2 inteiro; tirar `checkpoint2Unavailable`; conferir o head; push; não publicar a 0.7.0 | Peça 1; versão 0.8.0 |

## Estratégia de testes

Aceite em `tests/acceptance/RF-023-pr-draft.feature` e `RF-024-revisao-merge.feature`. O `pr-writer` é simulado com as ferramentas reais e título e resumo de fixture (como o `spec-writer`). O repositório temporário ganha um `origin` local (repositório `--bare`), e o fake do GitHub lê o head da branch dele pela pasta compartilhada.

| Cenário | Aceite | API / worker | Unidade |
|---|---|---|---|
| Aprovar o CP2 abre o PR draft | RF-023 | `pull-requests.test.ts` (head, draft, evento, comentário, transição) | `pullRequestBody`; `decideImplementationApproval` |
| Falha ao abrir o PR | RF-023 (fake recusa) | 424 e tarefa em `impl_review`; push recusado no MCP | motivos |
| Nova tentativa com /pr | RF-023 | abertura com CP2 já aprovado | — |
| PR já aberto | RF-023 | — | ferramenta (`mcp-server`) |
| CP3 | RF-024 | `approvals.test.ts` | `decidePullRequestApproval` |
| Revisor pede mudanças (P1) | RF-024, até o `save_spec` do `dev` | worker: feedback, evento, transição; API: `save_spec` em `implementing` | `reviewFeedbackBody`, `decideReviewerFeedback`, `planSpecSave` |
| Gates sem o delta | RF-024 | transição recusada | — |
| Fere regra / muda escopo / contraria documento | RF-024 (regra); os outros dois no worker | worker com o juiz fake | `decideReviewerFeedback`, avisos do status |
| Reaproveitar o PR | RF-024 | 200, volta a draft, descrição nova | — |
| PR fechado sem merge | RF-024 | worker | `decidePullRequestEvent` |
| Merge conclui (e fora de `in_code_review`) | RF-024 | worker, com a sincronização do `done` | as 31 transições (válidas e inválidas) |
| Aprovação do revisor | RF-024 | worker | `decidePullRequestEvent` |
| Revisão fora de `in_code_review` | — | worker + status | idem |
| Commits depois dos gates | RF-024 | `approvals.test.ts` | — |
| CP2 com feedback não aplicado | — | `approvals.test.ts` | — |

Também: isolamento de tenant de `pull_requests`; paridade Zod × OpenAPI dos schemas novos; textos contra a tabela da spec (`pull-requests-spec-texts.test.ts`); contrato do `GitProvider` com o fake e o adapter (respostas gravadas); webhook assinado de verdade (`rawBody`); caminho real da fila em `workflow-queue.test.ts`; `plugin.test.ts` (ferramentas permitidas, seções, versão); `GitWorkspace.push` com Git real.

## Riscos e decisões

- **Dependências novas:** nenhuma.
- **ADR:** 0018 (acima).
- **PR criado e transação que falha.** A chamada ao GitHub vem antes da transação. Na nova tentativa, `findOpenPullRequest` acha o PR da branch e ele é reaproveitado, em vez de o GitHub recusar por duplicidade.
- **Draft indisponível.** Em repositório privado de organização no plano gratuito o GitHub recusa PR draft. D7 mantém "sempre draft": a recusa vira o motivo da falha. Fica como limite conhecido.
- **Julgamento do revisor indisponível.** O job tenta 3 vezes; na última, a entrega fica `failed`, o PR fica `changes_requested` e o status mostra o aviso de P5. O GitHub não reentrega sozinho.
- **Custo de IA.** Uma chamada por revisão com mudanças pedidas em `in_code_review` (a tarefa sai do estado, então não repete). Nasce de evento externo, sem varredura; os testes usam o juiz fake e a fila própria.
- **Texto do revisor.** O corpo da revisão e dos comentários é gravado em `feedbacks.body` e vai ao juiz como dado delimitado, depois do `redactSecrets`. Pode conter trecho de código que o revisor colou; o diff nunca é lido. Acima de 10 000 caracteres é cortado com a marca "[…] (cortado)".
- **Entregas fora de ordem.** Cada evento decide pelo estado atual da tarefa e do PR, com a linha travada; evento que não cabe mais só atualiza o PR ou fica `ignored`.
- **Margem que o plano decide (diga se discorda):**
  - feedback aceito do revisor **não** gera comentário no Jira (a revisão já está no PR);
  - o comentário "PR aberto para revisão: {url}" sai só quando um PR novo é aberto, não no reaproveitamento;
  - PR mudado à mão no GitHub (pronto, draft, título) não move a tarefa; o CP3 funciona com o PR já pronto;
  - revisão só com comentário (`commented`) ou dispensada (`dismissed`) fica `ignored`;
  - o `specVersion` do CP2 e do CP3 é o da versão atual da spec;
  - o cenário "fere regra" do aceite usa uma frase que o juiz fake reconhece ("logar o CPF").

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (fornecedor só em `packages/integrations`; IA só no worker)
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação (RF-023 e RF-024)
- [x] Sem segredos no código; nenhuma variável nova
- [x] Tabela nova com `tenant_id`, RLS, down e teste de isolamento
- [x] Toda transição pela máquina de estados, com `DomainEvent` na mesma transação
