# Plano técnico — Feature 010

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-10, com as decisões P1 a P11 do mesmo dia). Plano aprovado por Luigi em 2026-12-10.

## Resumo da abordagem

A entrada na pipeline tem um único caminho, no worker: o job `issue.intake` relê a tarefa no Jira na hora de rodar, decide com uma função pura do domínio (`planIntake`) e grava tudo numa transação (tarefa, transição pela máquina de estados, eventos). Três gatilhos levam a ele:

1. **Webhook do Jira.** `JiraWebhookHandler.toDomainEvents` passa a emitir `issue.created` e `issue.updated` (só ids e nomes de campos alterados), e o `webhook.process` chama a entrada para cada um.
2. **`/issue-pilot:list`.** `GET /issues?assignee=me` enfileira `issues.intake.assigned` (as tarefas do dev no Jira) e espera o job terminar por um prazo curto. Se o prazo estoura, o Jira está fora do ar ou o dev não tem conta vinculada, a lista sai do banco com um aviso.
3. **`POST /issues/{issueKey}/dor-validation`.** Enfileira `issue.intake` para uma tarefa e espera do mesmo jeito.

A API não lê o Jira nem decide a DoR: só enfileira, espera e lê o banco. Assim a regra existe num lugar só, e a constituição ("sincronização com o issue tracker é assíncrona, no worker") continua valendo. As três rotas de leitura (`GET /issues`, `/{issueKey}`, `/status`) são consultas ao banco limitadas aos projetos do usuário. No MCP server entram `list_issues` (sai de `pending.ts`), `get_issue` e `get_issue_status`, e no plugin os comandos `list`, `show` e `status`.

Não há tela, tabela nova nem job agendado novo.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `GET /issues` (`listIssues`): descrição com o limite por projeto (P6) e a importação sob demanda com `assignee=me` (P7); resposta 200 ganha `sync` (`IssueListSync`, item 6); resposta `400` (`ValidationError`) para filtro inválido.
2. `GET /issues/{issueKey}` (`getIssue`): descrição dizendo que `spec`, `feedback` e `pullRequest` saem vazios até as features 011 a 014; 404 para tarefa de projeto sem acesso.
3. `GET /issues/{issueKey}/status` (`getIssueStatus`): mesma regra de acesso; ver item 7.
4. `POST /issues/{issueKey}/dor-validation` (`validateIssueReadiness`): `x-permission: pipeline.execute`; respostas `403` e `503` (fila fora ou prazo estourado) novas; descrição do `409` (tarefa fora de `needs_info`/`ready`) e de que a tarefa é relida no tracker.
5. `Issue`: novo campo `dorResult` (`passed` / `missing_fields` / `no_template`, nulo em tarefa gravada antes da 010); descrição de `externallyUpdatedSinceSpec` ("sempre `false` até a 011").
6. Novo schema `IssueListSync`: `{ status }`, com `status` em `ok`, `skipped` (não era `assignee=me`), `account_not_linked`, `tracker_unavailable`, `timeout`. O MCP server escolhe o aviso pelo código.
7. `IssueStatus`: novos campos `key` e `notices` (lista de textos prontos: sincronização pendente agora; "alterada depois da spec" na 011). `nextStep` continua obrigatório. Propriedades escritas por extenso (o helper de paridade não lê `allOf`).
8. `IssueDetail`: reescrito com as propriedades explícitas (hoje usa `allOf`), para entrar no teste de paridade.
9. Descrição de `transitionIssue`: a rota genérica não aceita `ready → needs_info` (é do sistema).

### `contracts/modelo-de-dados.md`

1. `issues`: colunas `dor_result text` (check dos três valores, nula) e `external_sync_requested_at timestamptz NOT NULL`; nota de que `updated_at` agora muda com edições vindas do Jira; parágrafo "Entrada (feature 010)".
2. Jobs sem tenant: `issues_pending_sync(before)` passa a comparar `external_sync_requested_at`.
3. `domain_events.event_type`: `issue.imported` (payload: tipo e estado inicial), `issue.dor_validated` (payload: `result`, `missingFields`, `templateId`, `templateVersion`, `trigger`: `webhook` / `list` / `api`), `issue.opt_in_label_removed`, `issue.intake_skipped` (payload: id externo e `reason: unmapped_type`; sem `issue_id`), `user.issue_tracker_account_linked` (ator `system`; payload: `userId`).
4. `users.issue_tracker_account_id`: quando o vínculo por e-mail acontece (na importação).
5. `webhook_deliveries`: entregas de tarefa criada/editada deixam de ser `ignored`.
6. Regras de integridade: tipo fora da tabela de nomes não vira linha em `issues`.

### `specs/glossario.md`

- Linha nova na tabela de transições: `ready → needs_info`, gatilho "tarefa editada no Jira deixa de cumprir a DoR", sistema. Diagrama de retornos atualizado.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato (Zod) | `issueSchema` com `dorResult`; `issueDetailSchema`, `issueStatusSchema`, `issueListSchema` (com `sync`), `listIssuesQuerySchema`; `ISSUE_INTAKE_MESSAGES` (comentários da DoR, avisos da lista, próximo passo por estado, texto do status); `DOR_RESULTS`; paridade com o OpenAPI e com a tabela de textos da spec | `packages/contracts/src/issues.ts`, `tests/issues-parity.test.ts`, novo `tests/issues-spec-texts.test.ts` |
| Domínio | `state-machine.ts`: transição `ready → needs_info` (23). Novo `workflow/intake.ts`: `mapTrackerIssueType(name)`, `evaluateReadiness(template, missingSections)`, `planIntake(...)` (ignora, importa, atualiza o espelho, revalida, comenta), `nextStepFor(state, …)`. `jobs.ts`: `ISSUE_INTAKE_JOB`, `ASSIGNED_INTAKE_JOB`, dados e opções. `issue-templates/template.ts`: `normalizeFieldLabel` sem acentos (P11). Catálogo de textos espelhado de contracts | `packages/domain/src/workflow/{state-machine,intake,jobs,events}.ts`, `issue-templates/template.ts`, testes em `packages/domain/tests/` |
| Banco | Migração `0016_issue_intake` + `down/0016_issue_intake.sql`: as duas colunas, o preenchimento de `external_sync_requested_at` com `updated_at` (tirando e repondo o `FORCE ROW LEVEL SECURITY`, como na `0013`), a função `issues_pending_sync` refeita. Repositório: `listIssues` (filtros, projetos permitidos, paginação), `findVisibleByKey`, `updateMirror`, `setDorResult`; `applyTransition`, `markSyncPending` e `requeueFailedSync` gravam `external_sync_requested_at`; `findUserByTrackerAccount` e `linkTrackerAccount` em `identity.ts`; `hasIntakeSkipped` em `events.ts` | `packages/db/src/schema/issues.ts`, `repositories/{issues,identity,events}.ts`, `migrations/` |
| Integrações | `TrackerIssue` ganha `priority` e `url`; adapter Jira lê `priority`. `toDomainEvents`: `issue.created` e `issue.updated` com `key`, `changed` (entre `summary`, `description`, `issuetype`, `priority`, `assignee`, `labels`), `optInLabelAdded` / `optInLabelRemoved` (do `changelog`) e `occurredAt`; mudança só de status ou de labels `ip:*` continua só com o evento da 009. `missingMarkdownSections` sem acentos. Fake: tarefas e comentários numa pasta compartilhada (`INTEGRATIONS_FAKE_DIR`), para a API, o worker e o teste verem o mesmo Jira no e2e | `packages/integrations/src/issue-tracker/*`, `jira/{jira-issue-tracker,jira-webhook-handler}.ts`, `fake/fake-integrations.ts` |
| Worker | Novo `workflow/issue-intake.ts`: `intakeIssue` (uma tarefa) e `intakeAssigned` (as do dev); lê o Jira fora da transação e grava dentro dela; depois do commit enfileira `issue.sync` e `issue.comment`. `webhook-events.ts` trata `issue.created`/`issue.updated`. `main.ts` registra os dois jobs na fila `workflow`; os dados dos jobs são conferidos em `tracker.ts` | `apps/worker/src/workflow/{issue-intake,webhook-events,tracker,enqueue}.ts`, `main.ts` |
| API | `IssuesController`: quatro rotas novas. Novo `IssueQueryService` (lista, detalhe, status, acesso por projeto a partir de `auth.permissions`) e `IssueIntakeService` (enfileira e espera). `WorkflowQueue` ganha `runIntake` e `runAssignedIntake` (espera com `QueueEvents`, prazo em `ISSUE_INTAKE_WAIT_MS`); `toIssue` com `dorResult` e `externallyUpdatedSinceSpec: false` | `apps/api/src/modules/workflow/*`, `infra/queues.ts`, `config` |
| MCP server e plugin | `tools/issues.ts` com `list_issues`, `get_issue`, `get_issue_status` (`read`); `list_issues` sai de `pending.ts`; filtros validados no handler, para o texto da spec; saída por `dataBlock`. Comandos `list.md`, `show.md`, `status.md`. Versão 0.4.0 (`version.ts` e `plugin.json`); `plugin/README.md` | `apps/mcp-server/src/tools/`, `messages.ts`, `plugin/commands/` |
| Web | Nenhuma mudança | — |
| Infra / configuração | `ISSUE_INTAKE_WAIT_MS` (API; padrão 8000) e `INTEGRATIONS_FAKE_DIR` (só com `NODE_ENV=test`) no `.env.example`; `playwright.config.ts` aponta API e worker para a mesma pasta | `.env.example`, `playwright.config.ts`, `tests/support/` |

### Como a entrada decide (`planIntake`)

| Situação | Resultado |
|---|---|
| Fora da pipeline, sem a label | Ignora, sem comentário |
| Fora da pipeline, com a label, tipo fora da tabela | Não entra; `issue.intake_skipped` e um comentário, só se ainda não houver esse evento para a tarefa |
| Fora da pipeline, com a label, tipo conhecido | Grava a tarefa em `ready` ou `needs_info`; `issue.imported` e `issue.dor_validated`; sincronização e, se `needs_info`, comentário |
| Na pipeline, em `needs_info` ou `ready` | Atualiza título, tipo, prioridade, responsável e `external_updated_at`; revalida; transição pela máquina de estados se o resultado mudou; `issue.dor_validated` e comentário só quando o resultado ou a lista de campos muda (P9) |
| Na pipeline, em outro estado | Atualiza o espelho e `external_updated_at`; o estado não muda |
| Label `issue-pilot` removida | `issue.opt_in_label_removed`; a tarefa continua (P10) |

Sem template para o tipo: `needs_info` com `dor_result = no_template` e o comentário "Não há template configurado…". O template é o efetivo do projeto (`resolveEffectiveTemplates`).

## Tabelas novas

Nenhuma. A migração `0016` só altera `issues`, que já tem `tenant_id`, RLS com `nullif(current_setting('app.tenant_id', true), '')::uuid` e teste de isolamento (009). O teste de isolamento existente continua passando; `issues-repo.test.ts` ganha os casos das colunas novas e da função refeita. A migração tem `down`.

## Pendências herdadas

| De | Pendência | Como é atendida |
|---|---|---|
| 001 | Cenário "Admin informa a conta do Jira" (`@depende-010 @fixme` em RF-003) | Sai do `fixme`: o Admin informa a conta, Ana roda `list_issues` e a importação sob demanda traz as tarefas daquela conta |
| 002 | Webhook assina criação e edição, filtrado por projeto (sem label no JQL) | A label é conferida na entrada, com a tarefa relida do Jira |
| 004 | Título de seção com acento diferente não casa | P11: comparação sem acentos nos dois lados, com o teste "Copiar modelo × leitura das seções" |
| 004 | A DoR vale contra a versão atual do template | Mantido; `issue.dor_validated` leva `templateVersion` |
| 007 | `list_issues` em `pending.ts`; cenário "MCP server aplica o tenant do token" (`@depende-010 @fixme` em RF-011) | Ferramenta implementada; cenário sai do `fixme` |
| 007 | Nota dizia que `get_issue_context` entra aqui | Corrigida na spec: fica na 011 (P5) |
| 008 | `blockingHealthChecks` em `IssueStatus` | Preenchido por `ConfigHealthService.blockingChecks` quando o dev tem repositório vinculado no projeto da tarefa; senão, lista vazia. Não bloqueia nada aqui (o bloqueio é da 011 e da 013) |
| 009 | `issues_pending_sync` depende de `updated_at` | Coluna `external_sync_requested_at`, na migração `0016` |
| 009 | Eventos de tarefa criada, editada e atribuída | No handler e no `webhook-events.ts` |
| 009 | Retrato velho da entrega do Jira | A entrada não usa o conteúdo da entrega: relê a tarefa; mudança só de status ou de labels `ip:*` (a nossa própria sincronização) não dispara a entrada |
| 009 | Texto "O status no Jira ainda está sendo atualizado." | Vai em `IssueStatus.notices` quando `externalSyncStatus === "pending"` |
| 009 | `toIssue` recebe o responsável já lido | A listagem lê os responsáveis numa consulta só |
| 012 | Mudança de escopo `resolved_in_tracker` quando a DoR passa | Fora daqui; a 010 só faz `needs_info → ready` e grava `issue.dor_validated`, que a 012 usa |

## Estratégia de testes

**Aceite** (playwright-bdd; o Jira é o fake com a pasta compartilhada, o worker do e2e processa os jobs):

| Cenário da spec | Onde | Como |
|---|---|---|
| Tarefa sem a label não entra | `RF-015-definition-of-ready.feature` | Webhook de criação; nenhuma linha em `issues`, nenhum comentário no fake |
| Label adicionada depois | RF-015 | Webhook de edição com a label no `changelog`; a tarefa aparece em `ready` ou `needs_info` |
| Tarefa completa fica pronta | RF-015 | Template com três obrigatórios; `ready` e evento `issue.dor_validated` |
| Tarefa incompleta volta ao PO | RF-015 | `needs_info` e o texto exato do comentário no fake |
| PO completa a tarefa | RF-015 | Edição no fake + webhook; `ready` |
| Tipo sem template | RF-015 | `needs_info` e o comentário de template ausente |
| Listar com filtros | `RF-016-consulta-de-tarefas.feature` | `CliSession` chama `list_issues`; só os bugs `ready` do dev, com as cinco colunas |
| Lista vazia | RF-016 | Texto exato |
| Filtro inválido | RF-016 | Texto exato, com os doze estados |
| Ver tarefa | RF-016 | `get_issue`: tarefa e estado; spec e feedback ausentes (P4) |
| Status e próximo passo | RF-016 | Tarefa semeada em `spec_review`; texto exato |
| Tarefa editada depois da spec | RF-016 | Completo, com `@depende-011 @fixme` |
| Tarefa sem acesso | RF-016 | "Tarefa não encontrada." |
| Admin informa a conta do Jira (001) | RF-003 | Sai do `fixme` |
| MCP server aplica o tenant do token (007) | RF-011 | Sai do `fixme` |

**API** (`apps/api/tests/issues.test.ts`, fila simulada): acesso por projeto na lista, no detalhe e no status (404 fora do projeto; papel no tenant inteiro vê tudo); filtros e paginação sem depender da primeira página; `assignee=any`; os cinco valores de `sync`; `dor-validation` (403, 404, 409, 503 e 200); `nextStep` dos doze estados; aviso de sincronização pendente; token de CLI e sessão do console; paridade de catálogos.

**Worker** (`apps/worker/tests/issue-intake.test.ts` e `webhook-events.test.ts`, fake do Jira): cada linha da tabela de `planIntake` de ponta a ponta; vínculo por e-mail e pelo id da conta; comentário não repetido; tipo fora da tabela comenta uma vez; Jira fora do ar devolve `tracker_unavailable` sem gravar; corrida com outra transição (`applyTransition` nulo); dados de job inválidos.

**Unidade:** domínio (`planIntake`, tabela de tipos, `nextStepFor`, a 23ª transição e as inválidas); integrações (`toDomainEvents` com payload de criação e de edição, malformado devolve vazio; seções sem acentos; `priority`); db (repositório e a função da varredura contra Postgres real); contracts (paridade e textos da spec); MCP server (as três ferramentas, com a API simulada do harness).

## Dependências novas

Nenhuma. `QueueEvents` já vem com o BullMQ.

## Riscos e decisões

- **A lista espera um job (ADR-0013, aprovada com o plano em 2026-12-10; escrita na Fase A).** `GET /issues?assignee=me` enfileira e espera até 8 s. Vantagem: a regra da entrada fica só no worker e a API continua sem ler o Jira. Custo: uma conexão `QueueEvents` a mais na API, e a lista com o worker parado sai do banco com o aviso de prazo. A alternativa é a API ler o Jira e decidir a DoR, o que duplica a regra ou pede um pacote novo.
- **Textos novos, aprovados com o plano em 2026-12-10** (já na tabela da spec):
  - Aviso sem conta vinculada: "Sua conta do Jira ainda não está vinculada. Peça a um Admin para informá-la em Usuários."
  - Aviso com o Jira fora do ar ou prazo estourado: "Não foi possível consultar o Jira agora. A lista pode estar desatualizada."
  - Comentário de tipo não suportado: "O tipo {tipo} não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike."
  - Filtro de tipo inválido: "Tipo inválido: {valor}. Use um destes: feature, bug, chore, spike."
  - Próximo passo em `needs_info` sem template: reaproveita "Não há template configurado para {tipo}. Fale com o PO responsável pelos templates."
  - Linha do status: "Estado: {estado} ({checkpoint}). Próximo passo: {texto}", com "(checkpoint n)" só nos estados de checkpoint.
- **Formato real do Jira.** Os nomes dos campos no `changelog` (`issuetype`, `assignee`, `priority`, `labels` com `fromString`/`toString`), a entrega de criação (sem `changelog`) e a visibilidade do e-mail do responsável só são conferidos no roteiro manual. Os testes usam payloads montados a partir do Registro da T27 da 002.
- **Template criado depois.** Tarefa em `needs_info` por falta de template não é revalidada quando o PO cria o template; só na próxima edição no Jira ou no próximo `list` do responsável. A spec não pede mais que isso.
- **Tarefa sem responsável vinculado.** Entra na pipeline com `assignee` nulo e não aparece no `list` de ninguém até o vínculo existir.
- **Tipo trocado no Jira** em tarefa na pipeline: o espelho é atualizado; se o tipo novo está fora da tabela, o tipo gravado fica como estava.
- **Custo e testes × worker do compose.** Nenhum job novo varre o banco nem chama IA. Os jobs novos só nascem de webhook ou de pedido do usuário, e o e2e usa o prefixo de fila próprio.
- **Outras ferramentas de tarefas no futuro.** O código novo desta feature não aumenta o acoplamento ao Jira: a entrada abre o tracker só por `openIssueTracker` e usa a interface `IssueTrackerProvider`; o fornecedor gravado na tarefa vem de `integration.provider`, nunca do literal `"jira"`; `issue.created`/`issue.updated` são eventos normalizados, sem campo próprio do Jira; a tabela de tipos e a regra da label ficam no domínio, sem fornecedor. O que continua específico do Jira (escolha do adapter por fornecedor, renovação de token, rota e registro de webhook, textos que dizem "Jira") já existia e não é refeito aqui; fica para a feature que trouxer o segundo tracker (`docs/roadmap.md` › 5).
- **Margem da spec:** `assignee=any` existe no contrato e não é usado por nenhum comando; fica implementado e testado só na API.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (domínio sem fornecedor; ORM só em `packages/db`; API sem ler o Jira)
- [x] Contrato atualizado antes do código (lista acima, na Fase A)
- [x] Testes de aceite antes da implementação (RF-015 e RF-016 falhando na Fase A)
- [x] Sem segredos no código; variáveis novas no `.env.example`
