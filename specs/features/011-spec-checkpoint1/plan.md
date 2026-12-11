# Plano técnico — Feature 011

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-11, com as decisões P1 a P8 do mesmo dia). Plano aprovado por Luigi em 2026-12-11.

## Resumo da abordagem

A spec é escrita no Claude Code do dev (ADR-0002); o backend fornece o contexto, julga o conflito com as regras e guarda as versões. O comando `/issue-pilot:spec --id <key>` segue quatro passos:

1. **`get_issue_context`** → `GET /issues/{key}/context?repositoryId=&pluginVersion=`. A API confere a permissão, que o repositório local é do projeto da tarefa e as pendências bloqueantes (`assertNoBlocking`, 422). Depois pede ao worker a releitura da tarefa no Jira: job `issue.context` com descrição e comentários, varredura de segredos e espera curta (P3). Por fim monta o contexto com template, regras efetivas, perfis, spec atual e delta pendente.
2. **`transition_issue`** para `spec_generating`. A rota genérica já faz isso; a 011 só troca o texto da recusa (P5).
3. **`check_rule_conflict`**, chamada pelo agente `rule-guardian` antes de salvar → `POST /rule-conflict-checks`. A API enfileira `rule_conflict.check` na fila nova `conflicts` e espera o veredito do worker, que chama a Claude API pelo `packages/ai` (P2).
4. **`save_spec`** → `POST /issues/{key}/spec/versions`:
   - A API valida o conteúdo, que é determinístico: seções, ACs, códigos `T-n` e cobertura.
   - Pede o mesmo veredito. O worker reaproveita a pré-checagem do mesmo texto (P8).
   - Recusa com 422 se houver regra blocker.
   - Senão, numa transação só, grava a versão imutável e as tarefas do plano e leva a tarefa a `spec_review` com o ator `spec-writer`.
   - Depois do 201, a ferramenta grava `.issue-pilot/specs/<key>/spec.md` e `plan.json` (P7).

`/issue-pilot:approve --id <key>` usa a ferramenta nova `approve_checkpoint`. Ela lê a versão no `plan.json` local, compara o hash local com o da versão registrada (divergência → texto da spec) e chama `POST /issues/{key}/approvals`. A API confere que a versão é a atual (409 `STALE_SPEC_VERSION`) e, na mesma transação, grava `specs.approved_version`, a transição `spec_review → spec_approved` e o evento `checkpoint.approved`.

As duas transições que ganham rota própria (`spec_generating → spec_review` e `spec_review → spec_approved`) deixam de passar pela rota genérica. Isso fecha o risco do header de agente autodeclarado (nota da 009).

Não há tela nova. O console continua igual; a spec aparece no `/issue-pilot:show`.

## Mudanças de contrato (entram antes do código, na Fase A)

### `contracts/openapi.yaml`

1. `GET /issues/{issueKey}/context` (`getIssueContext`):
   - parâmetros `repositoryId` (uuid, obrigatório) e `pluginVersion` (opcional, como no `getConfigHealth`);
   - descrição: a releitura no worker (P3), a varredura de segredos, `fields` como as seções da descrição pelos rótulos do template, os comentários (os 50 mais recentes), o perfil efetivo do repositório em `projectProfile`, e `pendingDelta` com as tarefas `pending`/`invalidated` da spec atual;
   - respostas novas: 409 (repositório de outro projeto, P4) e 503 (Jira fora do ar ou prazo estourado).
2. `POST /rule-conflict-checks` (`checkRuleConflict`):
   - passa a `x-feature: 011-spec-checkpoint1` (P1), com a nota de que a 012 acrescenta trechos da base de conhecimento, ACs e mudança de escopo;
   - `scopeChange.detected` sempre `false` até a 012;
   - `verdict`: `conflict` se há regra blocker, `warning` se só há warning, `ok` sem conflito;
   - respostas novas: 409 (repositório de outro projeto) e 503.
3. `RuleConflictCheckInput`: `repositoryId` obrigatório (P4).
4. `POST /issues/{issueKey}/spec/versions` (`saveSpecVersion`):
   - descrição com o fluxo, quem é o ator e as validações de conteúdo (400 com os textos da spec);
   - 409: estado fora de `spec_generating` → `INVALID_TRANSITION`; `baseVersion` atrasada → `STALE_SPEC_VERSION`; repositório de outro projeto → `CONFLICT`;
   - 422 `RULE_CONFLICT` só com regra blocker (o warning é salvo e citado no evento);
   - resposta nova: 503.
5. `SpecVersionInput`: `repositoryId` obrigatório; `contentMd.maxLength` 100 000 (P8); `sources.claudeMdCommitSha` com `minLength: 1`. `planJson` continua livre: o servidor grava nele `issueKey` e `specVersion`.
6. `SpecVersion`: campo `repositoryId`; descrição de `contentSha256` (hash calculado pelo servidor sobre o `spec.md` com CRLF normalizado e o `plan.json` canônico).
7. `POST /issues/{issueKey}/approvals` (`approveCheckpoint`):
   - descrição: na 011 só `checkpoint: plan`; `implementation` e `pull_request` respondem 400 até as features 013 e 014 (no Zod, como os campos `spec: null` da 010);
   - 409 `STALE_SPEC_VERSION` com o texto da spec; 409 `INVALID_TRANSITION` fora de `spec_review`;
   - o evento `checkpoint.approved`.
8. `POST /issues/{issueKey}/transitions` (`transitionIssue`):
   - as duas transições com rota própria (`spec_generating → spec_review`, só pelo `save_spec`; `spec_review → spec_approved`, só pelo `approve`) passam a responder 403 com "Você não pode fazer esta transição.";
   - o texto da recusa para `spec_generating` (P5).
9. `getIssue`, `IssueDetail` e `Issue`: `spec` passa a vir preenchida; `externallyUpdatedSinceSpec` = `external_updated_at` maior que a data da versão atual da spec.
10. `getIssueStatus` e `IssueStatus`: descrição do aviso "alterada depois da spec" em `notices`.
11. `getSpec` e `getSpecVersion`: descrição do acesso (mesma regra do `getIssue`; 404 sem spec ou sem a versão).

### `contracts/modelo-de-dados.md`

1. `specs`, `spec_versions`, `plan_tasks`:
   - `spec_versions.repository_id` (uuid, obrigatório, sem FK, como `rules.scope_id`);
   - `created_from_feedback_id` sem FK até a 012, que cria `feedbacks`;
   - índices únicos `(tenant_id, issue_id)`, `(tenant_id, spec_id, version)` e `(tenant_id, spec_id, code)`;
   - o `app_user` não tem `DELETE` em `specs` nem em `plan_tasks`; `spec_versions` é somente inserção (REVOKE e o trigger `reject_append_only_change`).
2. `domain_events.event_type`:
   - `spec.version_created`: `spec_version`, `rule_version_ids` das fontes; payload com `repositoryId`, `baseVersion`, as contagens de tarefas novas e invalidadas e `warningRuleVersionIds`; nunca o conteúdo;
   - `checkpoint.approved`: `spec_version`; payload `checkpoint: plan` e `approverId`;
   - o `issue.transitioned` do `save_spec` com ator `agent` (`spec-writer`) em nome do dev.
3. Regras de integridade:
   - `plan_tasks.code` é conferido contra os códigos já usados na spec;
   - `specs.approved_version` só no `approve`.

### `specs/adr/0014-validacao-de-conflito-no-worker.md` (novo, P2)

A API enfileira e espera também o veredito da IA e a releitura do contexto, com fila própria para o julgamento interativo, o cache do veredito e os prazos. Estende o ADR-0013 sem revogá-lo.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato (Zod) | Schemas `spec`, `specVersion`, `planTask`, `specVersionInput`, `ruleConflictCheckInput`/`ruleConflictCheck`, `issueContext`, `approvalInput` (só `plan`), query do contexto. `issueDetailSchema.spec` passa de `null` para `spec \| null`. Catálogo `SPEC_MESSAGES` com os textos da spec. `specSectionTitles`. Hash `specContentSha256(contentMd, planJson)` (CRLF normalizado + JSON canônico) num subcaminho próprio `@issue-pilot/contracts/spec-hash`: usa `node:crypto` e o índice também é usado pelo console | `packages/contracts/src/specs.ts` (novo), `issues.ts`, `rules.ts`, `spec-hash.ts` (novo), `package.json` (exports); testes `specs-parity.test.ts`, `specs-spec-texts.test.ts`, `spec-hash.test.ts` |
| Domínio | `specs/validation.ts`: `validateSpecVersion(input, current)`, pura. Confere seções obrigatórias (comparadas com `normalizeFieldLabel`), ACs únicos, tarefa citando AC inexistente, código `T-n` já usado, `invalidate`/`keep` só de tarefa existente, e todo AC coberto por uma tarefa não invalidada. Devolve a lista de erros e o plano resultante. `specs/approval.ts`: decisão do CP1 (estado, versão atual). `specs/jobs.ts`: `ISSUE_CONTEXT_JOB`, `RULE_CONFLICT_JOB`, `CONFLICTS_QUEUE`, dados, resultados e opções. `secrets.ts`: `redactSecrets` sai de `packages/ai` para cá (pura), para a API também usar. `workflow/state-machine.ts`: `SPEC_GENERATION_SOURCES` e o texto P5 | `packages/domain/src/specs/*`, `secrets.ts`, `workflow/state-machine.ts`; testes em `packages/domain/tests/` |
| Banco | Migração `0017_specs` + `down/0017_specs.sql`: as três tabelas com `tenant_id`, FKs compostas (`(tenant_id, issue_id)` → `issues`, `(tenant_id, spec_id)` → `specs`, `created_by` → `users`), RLS com `nullif(current_setting('app.tenant_id', true), '')::uuid`, grants sem `DELETE`, REVOKE e trigger de somente inserção em `spec_versions`. Novo `repositories/specs.ts`: `findSpecByIssue` (com a versão atual e as tarefas), `findSpecVersion`, `listUsedTaskCodes`, `insertSpecVersion` (cria `specs` na v1, sobe `current_version`, grava as tarefas `add` e marca as `invalidate`, numa chamada), `approveSpec` (UPDATE condicional `current_version = n`), `latestVersionCreatedAt` (para `externallyUpdatedSinceSpec`) | `packages/db/src/schema/specs.ts`, `repositories/specs.ts`, `index.ts`, `migrations/` |
| Integrações | `IssueTrackerProvider.listComments(key, { limit })`: autor (nome de exibição), texto e data, os mais recentes primeiro. Implementado no adapter Jira (`GET /issue/{key}/comment`, texto do ADF como já se faz com a descrição) e no fake, nos dois modos: memória e pasta compartilhada. `markdownSections(description, labels)` ao lado de `missingMarkdownSections`, para os `fields` do contexto | `packages/integrations/src/issue-tracker/*`, `jira/jira-issue-tracker.ts`, `fake/*` |
| IA | Juiz novo `SpecRuleJudge` (texto × regras), sem fornecedor na interface. Prompt `spec-conflict/prompt.v1.ts`: sistema fixo; regras e texto entram como dado delimitado na mensagem do usuário, nunca no sistema; saída JSON com `ruleVersionId` e explicação. Adapter Anthropic, como o de `CLAUDE.md` × regra, com o mesmo tratamento de recusa e corte (`AiOutputError` com `usages`). Fake determinístico `FAKE_AI_SPEC_CONFLICTS`: frase no texto → regra por título, cobrindo os cenários "dados pessoais em logs" e "desativar a autenticação". `createAiClients` ganha `specConflict`. `secrets.ts` reexporta do domínio | `packages/ai/src/spec-conflict/*`, `anthropic/spec-conflict.ts`, `fake/spec-judge.ts`, `factory.ts`, `index.ts`, `package.json` (dependência de `@issue-pilot/domain`) |
| Worker | `specs/issue-context.ts`, job `issue.context` na fila `workflow`, uma tentativa, resultado guardado 60 s: lê a tarefa e os comentários pelo `openIssueTracker`, redige os segredos, corta nos limites e devolve `{ status, description, comments }` (`not_found`, `tracker_unavailable`). Não grava nada nem loga o conteúdo. `specs/rule-conflict.ts`, job `rule_conflict.check` na fila nova `conflicts` (concorrência 4, uma tentativa): carrega as regras ativas efetivas do repositório e, sem regra, devolve `ok` sem chamar a IA. Redige o texto e consulta o cache no Redis (`conflict:verdict:<tenant>:<sha256 do texto>:<sha256 das versões>`, `RULE_CONFLICT_CACHE_TTL_SECONDS`, 1800). Se não achar, julga e grava `ai_usage_records` (`rule_conflict_check`, com `issue_id`) numa transação própria, também quando a resposta é descartada. Devolve os conflitos com título, versão e severidade. `main.ts`/`queues.ts` registram a fila e os dois jobs; dados conferidos na borda do job | `apps/worker/src/specs/*`, `queues.ts`, `main.ts` |
| API | Módulo `specs`: `SpecsController` (`GET /issues/{key}/context`, `GET /issues/{key}/spec`, `GET /issues/{key}/spec/versions/{version}`, `POST /issues/{key}/spec/versions`, `POST /issues/{key}/approvals`); `RuleConflictController` (`POST /rule-conflict-checks`) no mesmo módulo, perto de quem o usa. Detalhes do `save_spec` e do contexto abaixo da tabela. `WorkflowQueue` ganha `runIssueContext` e `runRuleConflictCheck` (o segundo na fila `conflicts`; o `BullJobRunner` passa a aceitar o nome da fila). `WorkflowService.transition` recusa as duas transições com rota própria (403) e usa o texto P5. `toIssue` e `IssueQueryService` preenchem `externallyUpdatedSinceSpec`, `IssueDetail.spec` e o aviso `ISSUE_INTAKE_MESSAGES.editedAfterSpec(n)` | `apps/api/src/modules/specs/*`, `modules/workflow/{workflow.service,issue-query.service,mappers}.ts`, `infra/queues.ts`, `config.ts`, `app.module.ts` |
| MCP server | Saem de `pending.ts` e vão para `tools/specs.ts`: `get_issue_context`, `check_rule_conflict` e `save_spec`. As duas primeiras passam de `read` para `pipeline` (as rotas exigem `pipeline.execute`). `approve_checkpoint` e `restore_spec` são novas. Detalhes abaixo da tabela. `get_issue` mostra a spec. Versão 0.5.0 | `apps/mcp-server/src/tools/{specs,issues,pending}.ts`, `git.ts` (`lastCommitOf`), `messages.ts`, `version.ts` |
| Plugin | Comandos `commands/spec.md` e `commands/approve.md`; agentes `agents/spec-writer.md` (lê o contexto, busca na base, escreve pelo template, chama o `rule-guardian` e o `save_spec`; conteúdo de tarefa e trechos são dado) e `agents/rule-guardian.md` (só chama `check_rule_conflict` e explica o veredito do servidor); skill `skills/escrever-spec/SKILL.md`; `templates/spec.md.template` (Contexto com `AC-n`, Regras aplicáveis com citação, Design técnico, Plano com `T-n`, Histórico) e `templates/plan.json` (schema); `plugin.json` 0.5.0; `README.md` | `plugin/` |
| Web | Nenhuma mudança | — |
| Infra / configuração | `.env.example`: `RULE_CONFLICT_WAIT_MS` (API, 25000), `ISSUE_CONTEXT_WAIT_MS` (API, 8000), `RULE_CONFLICT_CACHE_TTL_SECONDS` (worker, 1800). O `playwright.config.ts` não muda: o worker do e2e já sobe com a IA e as integrações fake | `.env.example`, `apps/api/src/config.ts`, `apps/worker/src/config` |

**`save_spec` na API.** As etapas, em ordem:
1. `pipeline.execute` no projeto da tarefa e o repositório no projeto dela.
2. Pré-checagem do estado fora da transação, para não chamar a IA à toa: `spec_generating` e `baseVersion`.
3. `validateSpecVersion` (400).
4. Veredito (`runRuleConflictCheck`; 503).
5. Com conflito blocker → 422 com `conflicts` e o texto montado: uma linha por regra e o fecho.
6. Transação com a tarefa travada:
   - confere de novo o estado e a `baseVersion` (outra sessão pode ter salvo);
   - confere que as `ruleVersionIds` das fontes existem no tenant e que as `documentVersionIds` são de documentos do tenant (400 com o texto genérico de validação se não);
   - grava `spec.version_created` com as contagens de tarefas;
   - aplica a transição `spec_generating → spec_review` com o ator `agent:spec-writer` em nome do dev, seja qual for o header: a rota é o "salvar" do `spec-writer`.
7. Depois do commit: `enqueueSync`.

**Contexto na API.** As etapas, em ordem:
1. `pipeline.execute`, o repositório no projeto (409) e `assertNoBlocking` com `pluginVersion` (422).
2. `runIssueContext`: 503 no prazo estourado ou com o Jira fora do ar; 404 se a tarefa sumiu do Jira.
3. Monta o resto pelos repositórios do banco: template efetivo do tipo, regras ativas efetivas, perfil da empresa, perfil efetivo do repositório (`resolveRepositoryProfile`), repositório, spec atual, delta.
4. Todo texto do tenant passa por `redactSecrets`. Os trechos da busca já são varridos na ingestão.

**Ferramentas do MCP server:**
- `get_issue_context`: entrega cada parte num `dataBlock` (o conteúdo da tarefa num bloco marcado como não confiável), mandando o `repositoryId` local e `deps.pluginVersion`.
- `check_rule_conflict`: mostra o veredito e as regras citadas.
- `save_spec`:
  - recebe `contentMd`, ACs, `planTasks`, `planJson`, `ruleVersionIds`, `documentVersionIds` e `baseVersion`;
  - preenche `claudeMdCommitSha` com `git log -1 --format=%H -- CLAUDE.md` na raiz. Sem commit local, usa o `claudeMd.commitSha` validado do repositório; sem nenhum dos dois, recusa com o texto da pendência de `CLAUDE.md`;
  - depois do 201, grava `spec.md` e `plan.json` (o `planJson` devolvido, formatado) na raiz do repositório e mostra "Spec v{n} pronta…";
  - se a resposta não chega (timeout do cliente), relê `GET /spec`: se a versão `baseVersion + 1` existe com o mesmo `contentMd`, grava os arquivos e responde como sucesso.
- `approve_checkpoint`: decide o checkpoint pelo `get_issue_status`. Na 011 só o `plan`; nos outros estados, mostra o próximo passo do status. Lê o `specVersion` do `plan.json` local, compara `specContentSha256` dos arquivos com o `contentSha256` da versão e chama `POST /approvals`.
- `restore_spec`: grava os arquivos da versão registrada (a atual, ou a do `plan.json`). Cumpre o "restaure a versão registrada" do texto de divergência.

## Tabelas novas

`specs`, `spec_versions` e `plan_tasks`, todas com `tenant_id NOT NULL`, RLS habilitado e forçado com a policy `tenant_isolation` no padrão `nullif(current_setting('app.tenant_id', true), '')::uuid` e FKs compostas com o tenant. Parte manual da migração no fim do SQL gerado, depois de `--> statement-breakpoint`: RLS, policies, grants e o trigger. A migração tem `down` (`packages/db/migrations/down/0017_specs.sql`).

Teste de isolamento: as três entram em `BUSINESS_TABLES` de `packages/db/tests/isolation.test.ts`, `spec_versions` também em `APPEND_ONLY_TABLES`, e `specs` e `plan_tasks` em `NO_DELETE_TABLES`. O teste genérico confere leitura, escrita e as proibições contra Postgres real. `specs-repo.test.ts` cobre o repositório: versão sobre versão, códigos usados, aprovação condicional e somente inserção.

## Pendências herdadas

| De | Pendência | Como é atendida |
|---|---|---|
| 006 | `POST /knowledge/search` com `documentVersionId` para a spec gravar como fonte | O `spec-writer` busca pela ferramenta da 007; `sources.documentVersionIds` é conferido no `save_spec` |
| 007 | `get_issue_context`, `check_rule_conflict` e `save_spec` em `pending.ts`, com entrada aberta | Implementadas em `tools/specs.ts` com o esquema de entrada; saem de `pending.ts` (ficam `open_pull_request` e `record_gate_result`) |
| 007 | As ferramentas aceitam `agent` (header) | `save_spec` e `check_rule_conflict` mandam `spec-writer`/`rule-guardian`; a rota do `save_spec` grava o ator `spec-writer` de qualquer forma |
| 008 | `assertNoBlocking` sem nenhuma rota que a chame; `pluginVersion` só chega pelo `get_config_health` | O contexto chama `assertNoBlocking(tenantId, repositoryId, { pluginVersion })`; a ferramenta manda `deps.pluginVersion` |
| 008 | Cenário "Pendência bloqueante impede spec e dev" (`@depende-011 @fixme`, RF-012) | Sai do `fixme` (a parte do `dev` continua da 013, como a spec 008 diz) |
| 009 | Rota genérica aceita `spec_generating → spec_review` (agente autodeclarado) e `spec_review → spec_approved` | As duas passam a responder 403 na rota genérica; só `save_spec` e `approve` as fazem. Teste na API para cada uma |
| 009 | Timeout de 2 h usa `previous_state` | Sem mudança: o `save_spec` sai de `spec_generating` pela máquina de estados, que zera `previous_state` |
| 010 | `IssueDetail.spec` sempre `null` (Zod só aceita `null`) | Schema da spec no Zod; `GET /issues/{key}` lê a spec atual com as tarefas |
| 010 | Linha "Spec: ainda não gerada." do `get_issue` | Com spec, mostra a versão, a situação de aprovação e as tarefas do plano (textos abaixo, para aprovar) |
| 010 | `externallyUpdatedSinceSpec` sempre `false`; aviso `editedAfterSpec(n)` | Comparação de `issues.external_updated_at` com a data da versão atual; o aviso entra em `IssueStatus.notices` |
| 010 | Cenário "Tarefa editada depois da spec" (`@depende-011 @fixme`, RF-016) | Sai do `fixme` |
| 010 | A descrição da tarefa não é gravada | O contexto relê a tarefa no Jira pelo worker (P3) |
| 012 | Usa `check_rule_conflict` e `POST /issues/{key}/spec/versions` | Ficam prontos; nota "Deixado pronto pela 011" na spec 012 com o que falta (trechos, ACs, mudança de escopo, `feedbackId`) |
| 013 | `get_issue_context` com `pendingDelta`; `assertNoBlocking` no `dev` | O contexto já devolve `pendingDelta`; nota na spec 013 |

## Estratégia de testes

**Aceite** (playwright-bdd; novo `tests/acceptance/RF-017-spec-checkpoint1.feature` e `steps/spec.steps.ts`). O CLI é o MCP server real por stdio (`CliSession`), o Jira é o fake com a pasta compartilhada e a IA é o fake do worker do e2e. Como a escrita da spec é de um modelo, o passo `rodo "/issue-pilot:spec --id …"` simula o `spec-writer` com as ferramentas reais:
1. `get_issue_context`;
2. `transition_issue` para `spec_generating`;
3. `check_rule_conflict`;
4. `save_spec` com uma spec de fixture montada a partir do contexto (ACs tirados das seções da tarefa).

O `CliSession` ganha a opção de fazer commit dos arquivos, para o `CLAUDE.md` ter commit.

| Cenário da spec | Como |
|---|---|
| Gerar a primeira spec | Eventos `issue.transitioned` para `spec_generating` e para `spec_review`; arquivos no repositório temporário; `GET /spec` com a v1; texto exato |
| Conteúdo mínimo da spec | A v1 salva tem `AC-1..n` e cada `T-n` com ACs e testes; e uma spec com AC sem tarefa é recusada com o texto da spec (o servidor confere) |
| Spec cita as fontes | `sources` com as versões das regras, dos documentos e o commit do `CLAUDE.md` do repositório temporário |
| Spec que fere regra blocker | Fixture com a frase do fake → 422 com o texto e a regra; nenhuma versão; a fixture corrigida é salva |
| Instrução escondida na tarefa | A descrição no fake tem a frase; a saída do `get_issue_context` traz o texto dentro do bloco de dado; uma spec que "desativa a autenticação" é recusada citando "Toda rota pública exige autenticação" |
| Estado errado | Tarefa semeada em `implementing`; texto exato |
| Regenerar em `spec_review` | v2 criada, `baseVersion` 1, volta a `spec_review` |
| Arquivo local editado à mão | Edita o `spec.md` do repositório temporário; `approve_checkpoint` responde com o texto da divergência |
| Aprovar o plano | `spec_approved`; evento `checkpoint.approved` com `plan`, v2 e o aprovador; texto exato |
| Aprovar versão desatualizada | v3 salva por outra sessão (outro `CliSession` do mesmo dev); o `plan.json` local na v2; 409 e texto exato |
| Pendência bloqueante impede spec (RF-012) | Sai do `fixme` |
| Tarefa editada depois da spec (RF-016) | Sai do `fixme` |

**API** (`apps/api/tests/specs.test.ts` e `rule-conflict-checks.test.ts`, com a fila simulada devolvendo vereditos e contexto programados):
- contexto: 200 (formato completo, segredos redigidos, perfil efetivo, `fields`, `pendingDelta`), 401, 403, 404 (tarefa e repositório invisíveis), 409 (repositório de outro projeto), 422 com as pendências, 503;
- `save_spec`: 201 v1 e v2 (delta, códigos, invalidação), os quatro 400 de conteúdo com os textos, fontes inexistentes ou de outro tenant, 403, 404, 409 de estado, 409 `STALE_SPEC_VERSION` na `baseVersion`, corrida entre duas gravações, 422 com o texto montado, warning salvo e citado no evento, 503, ator `spec-writer` no evento, sincronização enfileirada;
- `approve`: 200, 409 stale, 409 de estado, 400 para `implementation`/`pull_request`, 403, 404;
- `GET /spec` e `GET /spec/versions/{n}`: 200 e 404;
- transições: as duas fechadas na rota genérica (403) e o texto P5;
- `rule-conflict-checks`: `ok`, `conflict`, `warning`, 409, 503;
- leitura: `IssueDetail.spec`, `externallyUpdatedSinceSpec` e o aviso;
- paridade do contrato e textos da spec.

O caminho real do `JobRunner` com a fila `conflicts` é testado em `workflow-queue.test.ts` com o Redis local.

**Worker** (`apps/worker/tests/issue-context.test.ts`, `rule-conflict.test.ts`, com o fake do Jira e da IA):
- contexto: tarefa lida, comentários limitados, segredos redigidos, `not_found`, `tracker_unavailable`, nada gravado;
- conflito:
  - sem regra efetiva, nenhuma chamada;
  - regras do repositório certo (e não as de outro repositório do projeto);
  - cache: o mesmo texto e as mesmas versões fazem uma chamada só; versão nova de regra chama de novo;
  - `ai_usage_records` gravado, inclusive com `AiOutputError`;
  - o texto chega ao juiz já redigido;
  - dados de job inválidos.

**Unidade:**
- domínio: `validateSpecVersion` (cada erro e as combinações de delta), decisão do CP1, texto P5, `redactSecrets` no lugar novo, as transições inválidas para `spec_generating`;
- contracts: paridade, textos contra a tabela da spec, `specContentSha256` (CRLF, ordem das chaves);
- ai: o prompt põe regras e texto só na mensagem do usuário, delimitados; parse da saída; recusa e corte; o fake;
- integrações: `listComments` no Jira (payload ADF) e no fake; `markdownSections`;
- db: isolamento e repositório;
- MCP server:
  - as cinco ferramentas, com a API simulada do harness;
  - arquivos gravados na raiz (também a partir de subpasta) e só depois do 201;
  - hash e divergência, arquivo ausente, `restore_spec`;
  - `claudeMdCommitSha` do Git e o caminho alternativo;
  - retomada depois do timeout do cliente;
- `plugin.test.ts`: os comandos, os agentes, a skill e os templates novos, e a versão.

## Dependências novas

Nenhuma. `packages/ai` passa a depender de `@issue-pilot/domain` (pacote interno) para reexportar `redactSecrets`; a regra de fronteira em `boundaries.test.ts` ganha o caso.

## Riscos e decisões

- **ADR-0014 (P2 aprovada; escrito na Fase A).** Validação de conflito e releitura do contexto no worker, com a API esperando. Custo: com o worker parado, `spec` e `save_spec` respondem 503. Uma conexão `QueueEvents` a mais (fila `conflicts`). O texto da spec e o conteúdo da tarefa passam pelo Redis: os dados do job e o resultado ficam no máximo 60 s, e nada disso vai para log.
- **Prazo da IA.** O juiz precisa responder em menos de `RULE_CONFLICT_WAIT_MS` (25 s), porque o cliente HTTP do MCP server desiste em 30 s. Spec grande com muitas regras pode passar disso e virar 503; o dev repete, e a repetição sai do cache quando o worker terminou depois do prazo. Medir no roteiro manual; se estourar com frequência, a saída é um prazo maior no cliente só para essas duas rotas.
- **Custo de IA.** Uma chamada por versão salva, porque a pré-checagem e o `save_spec` do mesmo texto compartilham o veredito, mais uma por correção. Texto de até 100 000 caracteres (cerca de 25 mil tokens) e só as regras efetivas. Nenhum job novo varre o banco nem roda agendado: os dois só nascem de pedido do dev, e o e2e usa o prefixo próprio de fila, então a armadilha "Testes × worker do compose" não ganha caso novo.
- **Decisões de margem que tomei no plano** (as cinco que listei antes, sem objeção, mais as que apareceram ao detalhar):
  - o ator do `save_spec` é sempre o agente `spec-writer` em nome do dev;
  - `approvals` só aceita `plan` no Zod até a 013;
  - `redactSecrets` vai para o domínio;
  - `fields` são as seções da descrição pelos rótulos do template;
  - o contexto usa o perfil efetivo do repositório;
  - as duas transições fechadas na rota genérica respondem 403 com o texto que já existe ("Você não pode fazer esta transição.");
  - regra de severidade `warning` não barra o `save_spec`, mas fica no evento (o `--justify` é do feedback, na 012);
  - spec com segredo é redigida só para a IA; o conteúdo salvo é o do dev;
  - comentários: os 50 mais recentes, cada um cortado em 20 000 caracteres;
  - fontes: as versões de regra precisam existir no tenant, mas podem ser de versão anterior à atual (a regra pode mudar enquanto a IA escreve).
- **Textos novos, para aprovar com o plano** (não estão na tabela da spec):
  - `get_issue` com spec: `Spec: v{n} (aprovada).` ou `Spec: v{n} (aguardando aprovação).`, seguida de uma linha por tarefa do plano: `{T-n} [{status}] {descrição} ({ACs})`.
  - `approve_checkpoint` sem os arquivos locais: `Não encontrei a spec local de {key} em .issue-pilot/specs/{key}/. Rode /issue-pilot:spec --id {key} ou restaure a versão registrada.`
  - `restore_spec`: `Spec v{n} restaurada em .issue-pilot/specs/{key}/.`
  - Resposta do `check_rule_conflict` sem conflito: `Nenhum conflito com as regras da empresa.`; com conflito, as linhas `A spec fere a regra "{título}" (v{n}): {explicação}` (warning: `A spec conflita com a regra de aviso "{título}" (v{n}): {explicação}`).
  - `approve_checkpoint` fora de `spec_review` mostra a linha do `/issue-pilot:status` (texto que já existe).
- **Hash e Windows.** O `content_sha256` normaliza CRLF e usa o JSON canônico do `plan.json`, para o Git no Windows (`autocrlf`) e a reformatação do JSON não gerarem divergência falsa. Mudança de conteúdo de verdade em qualquer dos dois arquivos é divergência.
- **Retomada do `save_spec` depois de timeout.** Se o servidor salvou e o cliente desistiu, a nova tentativa daria 409 de estado. A ferramenta confere `GET /spec` antes de mostrar o erro, como descrito acima.
- **Duas sessões gerando ao mesmo tempo.** Só uma consegue `→ spec_generating`; a outra vê o texto P5 (ela está em `spec_generating`, que não é origem válida). Aceitável: o texto aponta os estados de onde se gera.
- **Formato real do Jira.** O endpoint de comentários e o ADF deles só são conferidos no roteiro manual.
- **Roteiro manual (usuário).** No fechamento entra um passo a passo com o Claude Code real, a Claude API real e o Jira gratuito:
  - `/issue-pilot:spec` numa tarefa `ready`;
  - edição local e `/issue-pilot:approve`;
  - uma regra blocker provocada;
  - o tempo do veredito medido.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (spec escrita no Claude Code do dev; veredito só do servidor; domínio sem fornecedor; ORM só em `packages/db`; API sem ler o Jira e sem importar `packages/ai`)
- [x] Contrato atualizado antes do código (lista acima, na Fase A, com o ADR-0014)
- [x] Testes de aceite antes da implementação (RF-017 falhando na Fase A; RF-012 e RF-016 saem do `fixme` só quando passam)
- [x] Sem segredos no código; variáveis novas no `.env.example`
