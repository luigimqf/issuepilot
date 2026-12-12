# Tarefas — Feature 011

> Gerado pelo agente a partir de `plan.md` (prompt P4c).
> Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo com as vizinhas marcadas.
> Todo teste novo precisa falhar pelo motivo esperado antes da implementação; o Registro anota o que falhou antes e o que passa depois.

## Fase A — Contratos e testes que falham

- [x] T01 [P] ADR-0014 "Validação de conflito e contexto da spec no worker; a API enfileira e espera" em `specs/adr/0014-validacao-de-conflito-no-worker.md`, a partir do template. Opções: job com espera; liberar `packages/ai` na API; API lendo o Jira. Fila `conflicts`, cache do veredito, prazos, dados no Redis por até 60 s. Inclui a linha na constituição §2, se ela citar o ADR. — **verificação:** `./scripts/check-placeholders.sh` sem pendência na ADR
- [x] T02 `contracts/openapi.yaml`: os 11 itens do plano.
  - `getIssueContext`: `repositoryId`, `pluginVersion`, 409 e 503.
  - `checkRuleConflict`: `x-feature: 011`, verdict, 409 e 503.
  - `RuleConflictCheckInput.repositoryId`.
  - `saveSpecVersion`: descrição, 409 e 503.
  - `SpecVersionInput`: `repositoryId`, `contentMd` ≤ 100 000, `claudeMdCommitSha` com `minLength`.
  - `SpecVersion.repositoryId` e `contentSha256`.
  - `approveCheckpoint`: só `plan`, 409.
  - `transitionIssue`: duas transições fechadas, texto P5.
  - Descrições de `getIssue`/`IssueDetail`/`Issue`, `getIssueStatus`/`IssueStatus`, `getSpec`/`getSpecVersion`.

  — **verificação:** `pnpm contract:check`
- [x] T03 [P] `contracts/modelo-de-dados.md`: os 3 itens do plano.
  - As três tabelas, com `repository_id`, os índices únicos e as proibições de `DELETE`/somente inserção.
  - Os eventos `spec.version_created` e `checkpoint.approved`, e o ator do `issue.transitioned` do `save_spec`.
  - As regras de integridade.

  — **verificação:** diff revisado
- [x] T04 `packages/contracts/src/specs.ts` (novo) e ajustes em `issues.ts`/`rules.ts`:
  - schemas `spec`, `specVersion`, `planTask`, `specVersionInput`, `ruleConflictCheckInput`/`ruleConflictCheck`, `issueContext`, query do contexto e `approvalInput` (só `plan`);
  - `issueDetailSchema.spec` como `spec | null`;
  - `SPEC_MESSAGES` com os textos da tabela da spec e os aprovados com o plano;
  - `SPEC_SECTION_TITLES`.

  Antes: `tests/specs-parity.test.ts` (Zod × OpenAPI) e `tests/specs-spec-texts.test.ts` (textos × tabela da spec). — **verificação:** `pnpm --filter @issue-pilot/contracts test`
- [x] T05 [P] `@issue-pilot/contracts/spec-hash` (subcaminho próprio em `package.json`): `specContentSha256(contentMd, planJson)` com CRLF normalizado e JSON canônico. Antes: `tests/spec-hash.test.ts`:
  - CRLF e LF dão o mesmo hash;
  - a ordem das chaves e a indentação do JSON não mudam o hash;
  - texto diferente muda;
  - o índice do pacote não importa `node:crypto`.

  — **verificação:** `pnpm --filter @issue-pilot/contracts test spec-hash`
- [x] T06 Suporte do aceite:
  - `CliSession` com opção de commit dos arquivos (o `CLAUDE.md` com commit) e leitura dos arquivos de `.issue-pilot/specs/`;
  - `World.seedSpec` (versão gravada direto no banco, para os cenários que começam em `spec_review`);
  - `World.specOf(key)`;
  - a fixture da spec simulada (`tests/support/spec-fixture.ts`: monta `contentMd`, ACs, tarefas e `planJson` a partir das seções da tarefa; variantes com conflito e com AC sem tarefa).

  — **verificação:** `pnpm typecheck`
- [x] T07 Aceite que falha: `tests/acceptance/RF-017-spec-checkpoint1.feature` (os 10 cenários da spec) e `steps/spec.steps.ts`.
  - O step `rodo "/issue-pilot:spec --id …"` de `cli.steps.ts` passa a simular o `spec-writer`: contexto → transição → checagem → `save_spec`.
  - `rodo "/issue-pilot:approve --id …"` chama `approve_checkpoint`.
  - Os cenários `@depende-011 @fixme` de RF-012 e RF-016 perdem as tags e ganham os steps que faltam.

  — **verificação:** os cenários falham pela ferramenta ou rota ausente (anotar cada motivo no Registro)

## Fase B — Domínio, banco, integrações e IA

- [x] T08 [P] Domínio, varredura de segredos: `redactSecrets` passa de `packages/ai/src/secrets.ts` para `packages/domain/src/secrets.ts`; `packages/ai` depende de `@issue-pilot/domain` e reexporta; regra de fronteira atualizada. Antes:
  - `secrets.test.ts` copiado para o domínio;
  - caso em `packages/config/tests/boundaries.test.ts`: `packages/ai` pode importar o domínio; a API continua sem `@issue-pilot/ai`.

  — **verificação:** `pnpm --filter @issue-pilot/domain test secrets`; `pnpm --filter @issue-pilot/ai test`; `pnpm --filter @issue-pilot/config test`
- [x] T09 [P] Domínio, validação da versão: `specs/validation.ts` › `validateSpecVersion(input, current)`. Confere:
  - seções obrigatórias por `normalizeFieldLabel`;
  - ACs únicos;
  - tarefa citando AC inexistente;
  - código `T-n` já usado;
  - `invalidate`/`keep` de tarefa inexistente;
  - todo AC coberto por tarefa não invalidada.

  Devolve os erros com os textos da spec e o plano resultante. Antes: `packages/domain/tests/spec-validation.test.ts`, um caso por erro, mais v1 válida e v2 com delta (nova, invalidada, mantida; tarefa `done` invalidada; código invalidado não volta). — **verificação:** `pnpm --filter @issue-pilot/domain test spec-validation`
- [x] T10 [P] Domínio, CP1, transições e jobs:
  - `specs/approval.ts` (estado `spec_review`, versão igual à atual, senão stale com a versão atual);
  - `SPEC_GENERATION_SOURCES` e o texto P5 em `state-machine.ts`;
  - `specs/jobs.ts` com `ISSUE_CONTEXT_JOB`, `RULE_CONFLICT_JOB`, `CONFLICTS_QUEUE`, dados, resultados e opções (uma tentativa, resultado guardado 60 s);
  - textos espelhados de contracts.

  Antes: `packages/domain/tests/spec-approval.test.ts`; casos em `state-machine.test.ts` (os nove estados de onde não se gera recebem o texto P5); caso em `apps/api/tests/catalog-parity.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/domain test`; `pnpm --filter @issue-pilot/api test catalog-parity`
- [x] T11 Migração `0017_specs`, com `down/0017_specs.sql`. Gerada por `pnpm db:generate`; a parte manual vai no fim: RLS com `nullif`, policies, grants sem `DELETE`, REVOKE e trigger `reject_append_only_change` em `spec_versions`. Schema em `packages/db/src/schema/specs.ts`. Antes:
  - as três tabelas em `BUSINESS_TABLES` de `isolation.test.ts`;
  - `spec_versions` em `APPEND_ONLY_TABLES`;
  - `specs` e `plan_tasks` em `NO_DELETE_TABLES`;
  - caso em `database.test.ts` (FK composta recusa issue de outro tenant).

  — **verificação:** `pnpm db:migrate` e `pnpm db:migrate:down` locais; `pnpm --filter @issue-pilot/db test isolation database`
- [x] T12 `specsRepo` (`packages/db/src/repositories/specs.ts`):
  - `findSpecByIssue`, com a versão atual e as tarefas;
  - `findSpecVersion`;
  - `listUsedTaskCodes`;
  - `insertSpecVersion`: cria `specs` na v1 e sobe `current_version` só se for a esperada; grava as tarefas `add` e marca as `invalidate` com a versão;
  - `approveSpec`: UPDATE condicional `current_version = n`; devolve nulo se mudou;
  - `latestVersionCreatedAt`.

  Antes: `packages/db/tests/specs-repo.test.ts`:
  - v1 e v2;
  - duas gravações com a mesma base (só uma vence);
  - aprovação de versão velha devolve nulo;
  - código único por spec;
  - outro tenant não enxerga.

  — **verificação:** `pnpm --filter @issue-pilot/db test specs-repo`
- [x] T13 [P] Integrações:
  - `IssueTrackerProvider.listComments(key, { limit })` no adapter Jira (`GET /issue/{key}/comment`, ADF → texto, mais recentes primeiro) e no fake (memória e pasta compartilhada);
  - `markdownSections(description, labels)` ao lado de `missingMarkdownSections`.

  Antes: casos em `jira-issue-tracker.test.ts` (payload ADF; limite; 404 → `not_found`), `integration-providers.test.ts` e `fake-shared-dir.test.ts` (comentário gravado por uma instância lido pela outra), e os de seções (título sem acento casa; seção só com comentário HTML fica vazia). — **verificação:** `pnpm --filter @issue-pilot/integrations test`
- [x] T14 [P] IA, juiz de conflito da spec:
  - `spec-conflict/judge.ts` (interface) e `prompt.v1.ts` (sistema fixo; regras e texto delimitados na mensagem do usuário);
  - `anthropic/spec-conflict.ts` (recusa, corte e saída fora do formato viram `AiOutputError` com `usages`);
  - `fake/spec-judge.ts` com `FAKE_AI_SPEC_CONFLICTS` ("dados pessoais em logs", "desativar a autenticação");
  - `createAiClients().specConflict`.

  Antes: `packages/ai/tests/spec-conflict.test.ts`:
  - o texto do tenant não aparece no system;
  - um delimitador no texto não fecha o bloco;
  - parse e ids desconhecidos descartados;
  - recusa e corte;
  - o fake.

  — **verificação:** `pnpm --filter @issue-pilot/ai test spec-conflict`

## Fase C — Backend

- [x] T15 Worker, contexto: `specs/issue-context.ts`, job `issue.context`. Lê a tarefa e os 50 comentários mais recentes pelo `openIssueTracker`, corta cada um em 20 000 caracteres, redige os segredos e devolve `{ status, description, comments }`; não grava nada nem loga o conteúdo. Registro em `queues.ts`/`main.ts`; dados conferidos na borda. Antes: `apps/worker/tests/issue-context.test.ts`:
  - tarefa lida;
  - segredo redigido;
  - limites;
  - `not_found`;
  - `tracker_unavailable` (Jira fora e integração desconectada);
  - dados inválidos.

  — **verificação:** `pnpm --filter @issue-pilot/worker test issue-context`
- [x] T16 Worker, conflito: `specs/rule-conflict.ts`, job `rule_conflict.check` na fila nova `conflicts` (concorrência 4).
  - Carrega as regras ativas efetivas do repositório; sem regra, `ok` sem chamar a IA.
  - Redige o texto e consulta o cache no Redis (`RULE_CONFLICT_CACHE_TTL_SECONDS`).
  - Grava `ai_usage_records` numa transação própria, também com `AiOutputError`.
  - Devolve os conflitos com título, versão e severidade.

  Antes: `apps/worker/tests/rule-conflict.test.ts`:
  - regra de outro repositório do projeto não entra;
  - cache: o mesmo texto e as mesmas versões fazem uma chamada; versão nova de regra chama de novo;
  - o consumo é gravado com `issue_id`;
  - o texto chega redigido ao juiz;
  - dados inválidos.

  — **verificação:** `pnpm --filter @issue-pilot/worker test rule-conflict`
- [x] T17 API, fila com espera: `WorkflowQueue.runIssueContext` e `runRuleConflictCheck`. O `BullJobRunner` aceita o nome da fila, com um `QueueEvents` por fila. Prazos `ISSUE_CONTEXT_WAIT_MS` e `RULE_CONFLICT_WAIT_MS`; fila fora ou prazo estourado viram `timeout`, sem rejeitar. Fila simulada em `tests/helpers.ts`. Antes: casos em `workflow-queue.test.ts` (Redis local: job da fila `conflicts` devolve o valor; prazo estourado). — **verificação:** `pnpm --filter @issue-pilot/api test workflow-queue`
- [x] T18 API, contexto: módulo `specs` com `GET /issues/{issueKey}/context`. Faz, em ordem:
  1. `pipeline.execute`, repositório do projeto (409) e `assertNoBlocking` com `pluginVersion` (422);
  2. `runIssueContext` (503/404);
  3. template efetivo, regras efetivas, perfis (efetivo do repositório), repositório, spec atual e delta; `fields` por `markdownSections`; `redactSecrets` em todo texto do tenant.

  Antes: `apps/api/tests/specs.test.ts › contexto`: 200 com o formato completo e segredos redigidos; 401; 403; 404 (tarefa e repositório invisíveis); 409; 422 com as pendências; 503. — **verificação:** `pnpm --filter @issue-pilot/api test specs`
- [x] T19 API, conflito: `POST /rule-conflict-checks` (`pipeline.execute` no projeto da tarefa; repositório do projeto; `verdict` por severidade; `scopeChange.detected: false`). Antes: `apps/api/tests/rule-conflict-checks.test.ts`: `ok`, `conflict`, `warning`, 400, 403, 404, 409, 503. — **verificação:** `pnpm --filter @issue-pilot/api test rule-conflict-checks`
- [x] T20 API, salvar versão: `POST /issues/{issueKey}/spec/versions`. Faz, em ordem:
  1. pré-checagem de estado e base;
  2. `validateSpecVersion` (400);
  3. veredito (503; 422 com o texto montado e `conflicts`);
  4. transação com a tarefa travada: estado e base de novo, fontes do tenant, versão, tarefas, evento `spec.version_created` e transição com o ator `spec-writer`;
  5. sincronização depois do commit.

  Antes: casos em `specs.test.ts`:
  - 201 v1 e v2;
  - os quatro 400 de conteúdo com os textos;
  - fontes de outro tenant;
  - 403; 404;
  - 409 de estado; 409 stale; 409 de repositório;
  - corrida entre duas gravações;
  - 422; warning salvo e no evento;
  - 503;
  - ator e `on_behalf_of` no evento;
  - sincronização enfileirada;
  - `content_sha256` igual ao `specContentSha256` do `planJson` devolvido.

  — **verificação:** `pnpm --filter @issue-pilot/api test specs`
- [x] T21 API, leitura e aprovação:
  - `GET /issues/{issueKey}/spec` e `/spec/versions/{version}` (acesso do `getIssue`; 404 sem spec ou sem versão);
  - `POST /issues/{issueKey}/approvals`: CP1 com `approved_version`, transição e `checkpoint.approved` na mesma transação; 409 stale com o texto; 409 de estado; 400 para os outros checkpoints;
  - `IssueDetail.spec`, `externallyUpdatedSinceSpec` e o aviso `editedAfterSpec(n)` no status.

  Antes: casos em `specs.test.ts` e `issues.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/api test specs issues`
- [x] T22 API, rota genérica de transições: `spec_generating → spec_review` e `spec_review → spec_approved` respondem 403 "Você não pode fazer esta transição." (também com o header `spec-writer`); destino `spec_generating` de origem inválida responde o texto P5. Antes: casos em `workflow.test.ts`; os testes da 009 que usavam essas duas transições passam a usar as rotas próprias ou `World`/helpers. — **verificação:** `pnpm --filter @issue-pilot/api test workflow`
- [x] T23 MCP server, contexto e conflito: `tools/specs.ts` com `get_issue_context` e `check_rule_conflict` (classe `pipeline`; mandam o `repositoryId` local e `deps.pluginVersion`; saída por `dataBlock`, com o conteúdo da tarefa num bloco de dado não confiável; textos do veredito). Saem de `pending.ts`. Antes: `apps/mcp-server/tests/specs.test.ts`:
  - blocos e aviso de dado;
  - instrução escondida fica dentro do bloco;
  - repositório não vinculado;
  - 422 com o texto da 008;
  - 503;
  - veredito com e sem conflito.

  — **verificação:** `pnpm --filter @issue-pilot/mcp-server test specs`
- [x] T24 MCP server, salvar: `save_spec` (sai de `pending.ts`).
  - `claudeMdCommitSha` por `git log -1 --format=%H -- CLAUDE.md` na raiz (`git.ts › lastCommitOf`), com o `claudeMd.commitSha` do repositório como alternativa.
  - Grava `spec.md` e `plan.json` na raiz só depois do 201.
  - Mostra "Spec v{n} pronta…".
  - Retoma depois de timeout do cliente conferindo `GET /spec`.

  Antes: casos em `specs.test.ts`:
  - aberto numa subpasta grava na raiz;
  - nada gravado no 422;
  - sem commit usa o validado;
  - sem nenhum, recusa;
  - timeout com a versão salva grava e responde sucesso;
  - 409 stale mostra o texto.

  — **verificação:** `pnpm --filter @issue-pilot/mcp-server test specs`
- [x] T25 MCP server, aprovar e restaurar: `approve_checkpoint` e `restore_spec` (novas), mais `get_issue` com a spec.
  - `approve_checkpoint`: checkpoint pelo status; fora de `spec_review`, a linha do status. Lê o `specVersion` do `plan.json`, compara `specContentSha256` com a versão e chama `POST /approvals`.
  - `restore_spec`: grava a versão registrada.
  - `get_issue`: versão, aprovação e tarefas do plano, no `dataBlock`.

  Antes: casos em `specs.test.ts` e `issues.test.ts`:
  - aprova;
  - divergência no `spec.md` e no `plan.json`;
  - CRLF não diverge;
  - arquivos ausentes;
  - stale;
  - fora de `spec_review`;
  - restaurar e aprovar em seguida;
  - `show` com e sem spec.

  — **verificação:** `pnpm --filter @issue-pilot/mcp-server test specs issues`
- [x] T26 Plugin:
  - comandos `commands/spec.md` (contexto → transição → `spec-writer`) e `commands/approve.md`;
  - agentes `agents/spec-writer.md` e `agents/rule-guardian.md`;
  - skill `skills/escrever-spec/SKILL.md`;
  - templates `templates/spec.md.template` (cinco seções) e `templates/plan.json` (schema);
  - versão 0.5.0 em `version.ts` e `plugin.json`; `plugin/README.md`.

  Conteúdo de tarefa e trechos sempre como dado. Antes: casos em `plugin.test.ts`:
  - arquivos existem e citam as ferramentas certas;
  - o template tem as cinco seções de `SPEC_SECTION_TITLES`;
  - versão igual.

  — **verificação:** `pnpm --filter @issue-pilot/mcp-server test plugin`; `pnpm --filter @issue-pilot/mcp-server bundle`; `claude plugin validate ./plugin`

## Fase D — Frontend e configuração

- [x] T27 [P] Frontend: nenhuma tela nesta feature (a spec aparece no `/issue-pilot:show`). Conferir que o console compila com `issueDetailSchema.spec` novo e que nenhum componente cliente importa `@issue-pilot/contracts/spec-hash`. — **verificação:** `pnpm --filter @issue-pilot/web typecheck`; `pnpm --filter @issue-pilot/web build`
- [x] T28 [P] Configuração:
  - `RULE_CONFLICT_WAIT_MS` e `ISSUE_CONTEXT_WAIT_MS` (API) e `RULE_CONFLICT_CACHE_TTL_SECONDS` (worker) no `.env.example`, no `docker-compose.yml` e nos leitores de configuração;
  - `RULE_CONFLICT_WAIT_MS` abaixo de 30 000 (prazo do cliente do MCP server).

  Antes: testes dos leitores (valor inválido impede a subida; espera ≥ 30 000 é recusada). — **verificação:** `pnpm --filter @issue-pilot/api test`; `pnpm --filter @issue-pilot/worker test`; `./scripts/check-placeholders.sh`

## Fase E — Fechamento

- [x] T29 Todos os testes de aceite passando, com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` (worker do compose parado ou filas conferidas antes, incluindo `bull:conflicts:wait`). — **verificação:** saída do Playwright no Registro; RF-017 completo e os dois cenários que eram `@depende-011` passando
- [x] T30 `pnpm lint && pnpm typecheck && pnpm contract:check && pnpm test && pnpm build`. — **verificação:** saídas no Registro
- [x] T31 Docs:
  - `spec.md`: status e "O que mudou na execução";
  - `specs/features/README.md`;
  - nota "Deixado pronto pela 011" nas specs 012 (rota e ferramenta de conflito; o que falta: trechos, ACs, mudança de escopo, `feedbackId`), 013 (contexto com `pendingDelta`; `assertNoBlocking`) e 014;
  - notas antigas que citam `check_rule_conflict` na 012 corrigidas.

  — **verificação:** diff revisado
- [x] T32 Armadilhas novas no `AGENTS.md`:
  - veredito e contexto pelo worker com espera; fila `conflicts`;
  - cache do veredito;
  - `redactSecrets` no domínio;
  - arquivos da spec gravados pela ferramenta;
  - hash com CRLF e JSON canônico;
  - transições fechadas na rota genérica;
  - step do `/spec` que simula o agente.

  — **verificação:** diff revisado
- [x] T33 Skill `verificacao` e resultado no Registro; sugerir a revisão independente (P4e). — **verificação:** relatório da skill no Registro
- [x] T34 Roteiro manual, passo a passo, com o Claude Code, a Claude API e o Jira gratuito reais (o arquivo do roteiro ficou fora do repositório, a pedido do Luigi; os passos são estes e o resultado está no Registro):
  - `/issue-pilot:spec` numa tarefa `ready`;
  - spec provocando uma regra blocker;
  - edição local e `/issue-pilot:approve`;
  - restaurar;
  - aprovar;
  - tempo do veredito medido;
  - formato real dos comentários do Jira.

  **Depende de você.** — **verificação:** resultado no Registro
- [x] T35 Correções da revisão independente (2026-12-11): retomar a geração em `spec_generating` (comando, aceite e cenário novo), P9 fechada e Q6 reescrita, textos de apoio na tabela da spec (com teste), veredito sobre a spec com os critérios e as tarefas novas (`specConflictText`), testes esperados obrigatórios na tarefa nova, 422 do `save_spec` no bloco de dados, `RuleConflict.ruleVersion` obrigatório, contexto guardado por 1 minuto no MCP server e repositório conferido de novo ao gravar. — **verificação:** lint, typecheck, `pnpm test` e `pnpm test:e2e` passam
- [x] T36 Correções da segunda revisão independente (2026-12-11): `approve` com versão desatualizada oferece restaurar a versão nova; segredo redigido antes do corte do comentário; aviso de retomada no `get_issue_context`; códigos `AC-n`/`T-n` sem zero à esquerda; limite por usuário da validação de conflito (429, texto novo na tabela); job do conflito com prazo e retirado da fila quando a API desiste; `save_spec` confere a versão salva também no 409 da nova tentativa e descarta o contexto guardado nas recusas; menores (trava `share` no repositório, bloco de dados no `approve` e no nome do repositório, data inválida do Jira, conexão própria do cache, BOM no `plan.json`); P10 registrada. — **verificação:** lint, typecheck, `pnpm contract:check`, `pnpm test` e `pnpm test:e2e` passam
- [x] T37 Correção da terceira revisão independente (2026-12-11): o aviso "alterada no Jira depois da spec" aparecia sem edição (o `updated` do Jira muda com a nossa sincronização e a entrada o gravava a cada passagem). Coluna `issues.external_content_sha256` (migração `0018_issue_content_hash` + down); a entrada só move `external_updated_at` quando o hash de título, descrição, tipo e prioridade muda; o fake do Jira muda `updatedAt` na transição, nas labels e nos comentários. Antes: `fake-shared-dir.test.ts` e três testes em `apps/worker/tests/issue-intake.test.ts`. — **verificação:** lint, typecheck, `pnpm contract:check`, `pnpm test` e `pnpm test:e2e` passam
- [x] T38 Detalhes menores da terceira revisão (2026-12-11): `save_spec` recusa com 422 `CONFIG_INCOMPLETE` (contrato: resposta `SpecRejected`, `RULE_CONFLICT` ou `CONFIG_INCOMPLETE`); BOM e quebras de linha no fim do `spec.md` local não contam no `approve`; gravação dos arquivos da spec recusa caminho que passe por link simbólico para fora do repositório (texto novo na tabela, a confirmar); `approve.md` sem a ambiguidade do "termine"; `AGENTS.md` sem a linha desatualizada do `assertNoBlocking`. Antes: `spec-versions.test.ts` (422), `specs.test.ts` e `spec-files.test.ts` do MCP server, `specs-spec-texts.test.ts`. — **verificação:** lint, typecheck, `pnpm contract:check`, `pnpm test` e `pnpm test:e2e` passam
- [x] T39 Textos e P10 (2026-12-11): "Limite de validações" e "Pasta da spec fora do repositório" aprovados; P10 fechada com (b), o adapter do Jira deixa de fora os comentários com `visibility` (contrato: descrição de `comments` em `getIssueContext`). Antes: o teste novo de `jira-issue-tracker.test.ts`. — **verificação:** lint, typecheck, `pnpm contract:check` e `pnpm test` passam
- [x] T40 Ressalvas da quarta revisão independente (2026-12-11; Luigi escolheu as saídas): os jobs `issue.context` e `rule_conflict.check` saem do Redis quando a API lê o resultado, e o worker apaga o que termina depois do `expiresAt` (que o contexto também passou a levar; o contexto vencido não lê o Jira); histórico de eventos da fila `conflicts` com cerca de 100 eventos (`CONFLICTS_EVENTS_MAX_LEN`); juiz de conflito com 60 s por pedido e sem novas tentativas do SDK (`SPEC_CONFLICT_REQUEST_OPTIONS`); teto de 100 mil caracteres no texto julgado (`specConflictTextTooLong`, na API e nas ferramentas `check_rule_conflict` e `save_spec`; texto "Spec grande demais", aprovado por Luigi em 2026-12-11; contrato: descrição e 413 em `saveSpecVersion`); P11 registrada (edição no Jira durante a geração). ADR-0014 e AGENTS.md atualizados. — **verificação:** lint, typecheck, `pnpm contract:check` e `pnpm test` passam

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-11 — Spec aprovada pelo Luigi. Git conferido antes de começar: working tree limpo, 010 na `main` (PR #11, `7da20db`); `main` local atualizada por fast-forward e branch `feat/011-spec-checkpoint1` criada dela. Nada commitado.
- 2026-12-11 — Oito dúvidas levantadas antes do plano (P1 a P8): dono da checagem de conflito, veredito síncrono × API sem `packages/ai`, releitura do Jira, repositório da spec, origem do texto de estado errado, textos que faltavam, arquivos locais e divergência, custo de IA. Luigi aprovou as recomendações; respostas em spec › Decisões registradas e os textos na tabela da spec.
- 2026-12-11 — Plano aprovado pelo Luigi, com as decisões de margem e os textos novos listados em plan › Riscos e decisões.
- 2026-12-11 — Tarefas aprovadas pelo Luigi. Início da execução pela T01.
- 2026-12-11 — T01: ADR-0014 (aceita) e a frase que o cita na constituição §2; `check-placeholders` sem pendência.
- 2026-12-11 — T02 e T03: os 11 itens do OpenAPI (`pnpm contract:check` passa) e os 3 do modelo de dados. Ao escrever os schemas Zod, três apertos no contrato, sem mudar o sentido: `IssueContext` passa a exigir `template`, `repository`, `currentSpec` e `pendingDelta` (a API sempre os devolve) e os campos de `untrustedContent`; `SpecVersion.sources` com os três campos obrigatórios; limites em `SpecVersionInput` (100 ACs, 200 tarefas, 200 fontes, 2 000 caracteres por texto; `coversAcceptanceCriteria` com o padrão `AC-n`). O `issue.transitioned` ganhou os valores `spec_saved` e `checkpoint` em `trigger`.
- 2026-12-11 — T04: antes, `specs-parity.test.ts` e `specs-spec-texts.test.ts` falhavam por `SPEC_MESSAGES` e pelos schemas inexistentes (21 de 22). Depois de `src/specs.ts` e `src/issue-context.ts` (arquivo próprio: depende das tarefas e da spec, e `issues.ts` depende da spec), 263 testes passam em contracts. `IssueDetail` entra na paridade só pela propriedade `spec` (`feedback` e `pullRequest` ainda não têm schema Zod). Os textos aprovados com o plano foram para a tabela da spec, marcados "(aprovado com o plano)", e o teste confere todos.
- 2026-12-11 — T05: antes, `spec-hash.test.ts` falhava por módulo inexistente; depois, 7 passam e `dist/spec-hash.js` é gerado. O separador entre o `spec.md` e o `plan.json` no hash é um byte nulo (não uma quebra de linha: o texto pode terminar com uma); contrato e modelo de dados dizem isso.
- 2026-12-11 — T06: `CliSession` com `commit`, `readFile`, `writeFile` e `headCommit`; `tests/support/spec-fixture.ts` (spec simulada com as variantes `ok`, `conflict`, `follows_instruction` e `uncovered`); `steps/spec.shared.ts` (`runSpecCommand`, `specAtVersion`, `saveFromAnotherSession`, `specOf`); `World.eventSpecVersions`. Mudança em relação à tarefa: não há `World.seedSpec`. Os cenários que começam "com a v1/v2" geram as versões pelo fluxo real (uma execução simulada do comando por versão), o que evita SQL direto nas tabelas novas e exercita o caminho inteiro. `pnpm exec tsc -p tsconfig.json` passa.
- 2026-12-11 — T07 (arquivos): `RF-017-spec-checkpoint1.feature` com os 10 cenários e `steps/spec.steps.ts`; o step do `/issue-pilot:spec` simula o `spec-writer` e o do `/issue-pilot:approve` chama `approve_checkpoint`; os dois cenários `@depende-011 @fixme` (RF-012 e RF-016) perderam as tags e os steps `pending` de `consulta.steps.ts` foram escritos. Ajustes de forma, sem mudar o sentido: o Contexto traz o projeto, o template e o login no repositório do projeto; "a tarefa" é a PAG-42; "Quando a spec é gerada" roda o comando numa tarefa em `ready`. `bddgen` gera os testes sem step faltando e o lint passa. **A execução que mostra as falhas ficou pendente: o Docker não estava no ar** (Postgres e Redis). Enquanto isso, só as tarefas sem banco da Fase B (T08, T09, T10, T13, T14) foram feitas; nenhuma delas cria rota ou ferramenta, então o motivo da falha do aceite não muda.
- 2026-12-11 — T08: antes, `packages/domain/tests/secrets.test.ts` falhava (13 de 13: `redactSecrets` não existia no domínio). `secrets.ts` foi movido para `packages/domain/src/`; `packages/ai` ganhou a dependência de `@issue-pilot/domain` e reexporta. Depois: domínio 13 de 13, `packages/ai` 90 e o caso novo de `boundaries.test.ts` (30) passam.
- 2026-12-11 — T09: antes, `spec-validation.test.ts` falhava por `validateSpecVersion` inexistente; depois, 13 casos passam. Cinco textos de apoio para casos que a tabela da spec não cobre, **não aprovados** (ficam em `SPEC_VALIDATION_MESSAGES`, do domínio): critério repetido ("O critério {AC-n} aparece mais de uma vez."), tarefa repetida ("A tarefa {T-n} aparece mais de uma vez."), tarefa nova incompleta ("A tarefa nova {T-n} precisa de descrição e de ao menos um critério de aceite."), tarefa inexistente ("A tarefa {T-n} não existe nesta spec.") e tarefa já invalidada ("A tarefa {T-n} já foi invalidada."). Decisão: tarefa mantida que cita um critério removido da spec também é erro ("cita um critério que não existe"); a seção vale como título de qualquer nível, fora de bloco de código.
- 2026-12-11 — T10: antes, `spec-approval.test.ts` falhava por funções inexistentes; depois, domínio com 363 testes. `decidePlanApproval`, `SPEC_GENERATION_SOURCES`, o texto P5 dentro de `invalidTransitionMessage`, `hasDedicatedRoute` e `specs/jobs.ts`. O caso de `catalog-parity.test.ts` (API) foi escrito depois do código (é só uma guarda de paridade): 20 passam.
- 2026-12-11 — T13: antes, 5 casos novos falhavam (`listComments` e `markdownSections` inexistentes); depois, integrações com 175 testes. O fake assina os comentários feitos pela integração com a conta da conexão ("Admin Acme") e grava a data.
- 2026-12-11 — T14: antes, `spec-conflict.test.ts` falhava (16 de 16); depois, `packages/ai` com 107 testes. Decisão: esforço `medium` no juiz (`SPEC_CONFLICT_EFFORT`), menor que o `high` das checagens em segundo plano, porque aqui o dev espera a resposta dentro do prazo do ADR-0014; a medir no roteiro manual. O fake reconhece a regra pelo começo do título, sem maiúsculas.
- 2026-12-11 — T07 (execução, com Postgres e Redis no ar e o worker do compose parado): `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e RF-017`: **10 de 10 falham**, todos no primeiro uso de `get_issue_context` ("Esta ferramenta ainda não está disponível nesta versão do plugin."), que é o motivo esperado. Os dois cenários que eram `@depende-011` (RF-012 e RF-016) passam pelo mesmo passo e só voltam a rodar no fechamento (T29).
- 2026-12-11 — T11: antes, `isolation.test.ts` falhava com `relation "specs" does not exist` (82 pulados). Migração `0017_specs` gerada pelo drizzle-kit, com a parte manual no fim (RLS com `nullif`, REVOKE de `DELETE` em `specs` e `plan_tasks`, REVOKE e triggers de somente inserção em `spec_versions`) e `down/0017_specs.sql`; o enum `plan_task_status` nasce aqui. `pnpm db:migrate`, `pnpm db:migrate:down` e `pnpm db:migrate` de novo rodaram sem erro. Depois: `isolation` e `database` com 101 testes (as três tabelas no teste genérico, mais os casos de somente inserção, sem `DELETE`, FK composta e os três índices únicos).
- 2026-12-11 — T12: antes, `specs-repo.test.ts` falhava por `specsRepo` inexistente (8 de 8); depois, 8 passam. Mudança em relação à tarefa: não há `listUsedTaskCodes` (a leitura da spec já traz todas as tarefas, inclusive as invalidadas) nem `latestVersionCreatedAt` (virou `currentVersionsByIssue`, para a lista de tarefas ler tudo numa consulta); os ids vêm de quem chama, como nos outros repositórios; `missingRuleVersionIds` e `missingDocumentVersionIds` conferem as fontes.
- 2026-12-11 — T15: antes, `issue-context.test.ts` falhava por módulo inexistente; depois, 11 passam (`apps/worker/src/specs/issue-context.ts`). Credencial revogada e integração desconectada também viram `tracker_unavailable`.
- 2026-12-11 — T16: o núcleo ficou em `packages/rules/src/spec-conflict.ts` (`checkRuleConflict`), porque a constituição põe ali o "motor de regras e checagem de conflito"; o worker só confere os dados do job e registra a fila. Antes, `packages/rules/tests/spec-conflict.test.ts` falhava (12 de 12, função inexistente) e `apps/worker/tests/rule-conflict.test.ts` também (fila `conflicts` ausente); depois, 12 e 11 passam. Decisões: regra `info` não é enviada ao modelo; o cache guarda só o veredito (ids das versões e explicações), com a chave feita de hashes (o texto não entra nela), sob o prefixo das filas; CRLF e LF são o mesmo texto; resposta inutilizável do modelo devolve `unavailable` (com o consumo gravado) e falha de rede derruba o job (a API responde 503 nos dois casos); mais de 50 regras efetivas viram lotes, com o texto marcado para o cache de prompt. **Diferença para o ADR-0014:** as explicações do veredito ficam no Redis pelos 30 minutos do cache (o ADR falava em 60 s para os dados dos jobs); o ADR é ajustado na T31.
- 2026-12-11 — T17: antes, os casos novos de `workflow-queue.test.ts` falhavam (`runIssueContext` e `runRuleConflictCheck` inexistentes); depois, 37 passam, inclusive o caminho real com o Redis local e um `Worker` em cada fila (`workflow` e `conflicts`). O `BullJobRunner` passou a ter uma fila e um `QueueEvents` por nome de fila. O resultado dos dois jobs vem do Redis e é conferido campo a campo antes de ser servido (resposta fora do formato vira `timeout`). A leitura de `ISSUE_CONTEXT_WAIT_MS` e `RULE_CONFLICT_WAIT_MS` (teto de 29 000) entrou aqui, com o teste; o resto da T28 (compose, `.env.example`, worker) fica para a T28.
- 2026-12-11 — T18 a T21: antes, os 34 testes de `specs.test.ts`, `spec-versions.test.ts` e `rule-conflict-checks.test.ts` falhavam (rotas inexistentes: 404); depois, 34 passam. Módulo `specs` (`SpecsService`, `SpecContextService`, dois controllers) e `workflow/issue-access.ts` (acesso e apresentação da tarefa, compartilhados com o módulo `workflow`). Decisões: (1) no `plan.json`, as chaves `issueKey`, `specVersion` e `tasks` são sempre do servidor (o plano resultante, com o status de cada tarefa): o contrato e o modelo de dados dizem isso; (2) as recusas de estado, versão base, conteúdo e fontes vêm antes do veredito, para não gastar chamada de IA; (3) o 422 traz só as regras blocker em `conflicts`; (4) com mais de um problema de conteúdo, a mensagem do 400 junta os textos; (5) texto de apoio **não aprovado** para fonte inexistente: "As fontes citam uma versão de regra ou de documento que não existe."; (6) `pendingDelta` traz as tarefas que não estão `done`; (7) `projectProfile` do contexto = convenções do projeto + parte técnica efetiva do repositório; (8) todo texto do tenant no contexto (regras, perfis, template, spec, título da tarefa) passa pela varredura de segredos na API; o do tracker já vem redigido do worker; (9) quem aprova é sempre o usuário, mesmo com o header de agente.
- 2026-12-11 — T22: a rota genérica recusa as duas transições com rota própria (403) e responde o texto P5. Três testes antigos de `workflow.test.ts` falharam com a mudança (usavam `spec_review → spec_approved` pela rota genérica) e passaram a usar `spec_approved → implementing`; os casos novos (403 com e sem o header de agente; texto P5 em cinco estados) foram escritos depois do código, porque o comportamento já estava exercitado pelos três que quebraram. `workflow.test.ts`: 23 passam. Suíte da API: 43 arquivos.
- 2026-12-11 — T23 a T25: antes, `apps/mcp-server/tests/specs.test.ts` falhava (25 de 25: as três ferramentas respondiam "ainda não está disponível" e as duas novas não existiam); depois, 26 passam e a suíte do MCP server tem 179. `tools/specs.ts` com as cinco ferramentas (todas de pipeline) e `spec-files.ts` (`SpecFileStore`: ler e gravar `.issue-pilot/specs/<chave>/` e o último commit de um arquivo), injetado como o ambiente local. `pending.ts` ficou com `open_pull_request` e `record_gate_result`; os testes de `server.test.ts` que usavam `get_issue_context` e `save_spec` como exemplo de ferramenta pendente passaram a usar essas duas. O `get_issue` mostra a spec. A regra de lint do MCP server passou a aceitar o subcaminho `@issue-pilot/contracts/spec-hash` (o lint acusou o import; caso novo em `boundaries.test.ts`, 31 passam). Dois textos de apoio **não aprovados**: "Esta pasta não é um repositório Git. Abra o Claude Code na pasta do repositório da tarefa." e "Não encontrei o commit do CLAUDE.md deste repositório. Rode /issue-pilot:doc para ver como resolver.". No `approve_checkpoint`, `plan.json` ilegível, sem `specVersion` ou com uma versão que o servidor não tem responde o texto de spec local ausente.
- 2026-12-11 — T26 (arquivos escritos; **uma decisão espera resposta**, ver abaixo): antes, 7 casos novos de `plugin.test.ts` falhavam por arquivo inexistente; depois, a suíte passa e `claude plugin validate ./plugin` valida (avisos antigos: autor, licença e ícone, que são do lançamento). Comandos `spec.md` e `approve.md`, agentes `spec-writer.md` e `rule-guardian.md`, skill `escrever-spec`, `templates/spec.md.template` e `templates/plan.json`; versão 0.5.0 nos três lugares; `plugin/README.md`. **Ponto fora da spec:** a Q6 diz que o `rule-guardian` chama `check_rule_conflict` antes do `save_spec`, mas no Claude Code um subagente não inicia outro subagente, e o texto da spec está com o `spec-writer`. Do jeito que ficou, o `spec-writer` chama `check_rule_conflict` ele mesmo (com `agent: "spec-writer"`) e depois o `save_spec` com o mesmo texto; o `rule-guardian` existe como agente separado (só confere e explica), para o feedback da 012. A alternativa fiel à letra (o comando orquestra `spec-writer` → `rule-guardian` → `save_spec`) faz o texto inteiro da spec passar quatro vezes pelo modelo e aumenta a chance de o texto conferido e o salvo diferirem (aí o cache do veredito não serve e o servidor paga duas chamadas).
- 2026-12-11 — T27: nenhuma tela; `pnpm --filter @issue-pilot/web typecheck` passa e nenhum arquivo do console importa `spec-hash` (o build do console roda na T30).
- 2026-12-11 — T28: `ISSUE_CONTEXT_WAIT_MS`, `RULE_CONFLICT_WAIT_MS` e `RULE_CONFLICT_CACHE_TTL_SECONDS` no `.env.example` (o compose lê o `.env` por `env_file`, então não mudou). O leitor da API tem teste (T17); o TTL do cache é lido no `main.ts` do worker por `positiveIntEnv`, como as outras variáveis dele, sem teste próprio.
- 2026-12-11 — T29: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`, só com Postgres e Redis do compose no ar (worker do compose parado). Primeira execução só de RF-017 com o código: **10 de 10 passaram**. Primeira execução da suíte completa: 240 passaram e **7 falharam**, todas por causa das mudanças desta feature: (1) `tests/e2e/mcp-server.spec.ts` esperava 16 ferramentas (são 18); (2) "Auditor tenta comando de pipeline" (RF-011): o step novo do `/spec` tentava preparar a tarefa sem projeto no cenário; (3 a 6) quatro cenários de RF-014 aprovavam o plano ou salvavam a spec pela rota genérica, agora fechada (403): passaram a usar as rotas próprias, com `World.seedSpec` para a tarefa que começa em `spec_review`; (7) "Tarefa editada depois da spec" (RF-016): a tarefa gravada no banco tinha outro id no fake do Jira, o webhook de edição tentava importá-la de novo e a entrega falhava. Execução final: **247 passaram, 0 pulados, 0 falharam** (1,3 min). Os dois cenários que eram `@depende-011` passam.
- 2026-12-11 — T30, depois da última mudança de código: `pnpm lint` (eslint e prettier) sem erro; `pnpm typecheck` 18 de 18; `pnpm contract:check` válido; `pnpm test` 19 de 19 tarefas (domain 363, contracts 270, ai 107, integrations 175, config 31, db 349, rules 56, knowledge 49, worker 144, api 671, mcp-server 179 e 1 pulado, web 47), com a limpeza da base dos testes no fim; `pnpm build` 11 de 11. Filas `rules`, `knowledge`, `workflow` e `conflicts` do Redis do compose com 0 em espera.
- 2026-12-11 — T31 e T32: spec com o status, "O que mudou na execução", os textos de apoio não aprovados, os limites conhecidos e a pergunta P9; `specs/features/README.md`; nota "Deixado pronto pela 011" nas specs 012, 013 e 014; ADR-0014 com o que o cache guarda e onde fica o motor; nove armadilhas novas e quatro corrigidas no `AGENTS.md`. Não mexi na nota "Deixado pronto pela 007" da spec 012 (ela diz que `check_rule_conflict` "entra aqui"): a nota nova da 011 diz que ficou superada.
- 2026-12-11 — T33, skill `verificacao`:
  - **Comandos:** lint, typecheck, `pnpm test`, build e `pnpm test:e2e` passam (números na T29 e na T30). Depois deles só mudaram arquivos Markdown; o `pnpm lint` rodou de novo e passa.
  - **Spec:** os 10 cenários têm teste de aceite e passam, mais os dois herdados (RF-012 e RF-016). Ressalva: "Conteúdo mínimo", "Spec cita as fontes" e "Instrução escondida" são conferidos com uma spec de fixture e com o juiz fake; o texto que o modelo de verdade escreve e o veredito real só são vistos no roteiro manual (T34). Implementado além do texto da spec, tudo registrado: `restore_spec` (aprovada com o plano), a retomada do `save_spec` depois de timeout, os textos de apoio não aprovados e o desenho do `rule-guardian` (P9, em aberto).
  - **Contrato:** as seis rotas respondem os códigos do OpenAPI (testes da API); paridade Zod × OpenAPI para `Spec`, `SpecVersion`, `PlanTask`, `SpecVersionInput`, `RuleConflictCheck(Input)`, `RuleConflict` e `IssueContext`; `IssueDetail` só pela propriedade `spec`; o corpo de `approvals` não entra na paridade (o Zod só aceita `plan`, de propósito). A migração `0017_specs` segue o modelo de dados e tem `down`.
  - **Interface:** não há tela. Os textos da tabela são conferidos por `specs-spec-texts.test.ts`.
  - **Higiene:** variáveis novas no `.env.example`; nenhum `console.log` novo; nenhum `.env` alterado; o texto da spec, o conteúdo da tarefa e as explicações do modelo não vão para log nem para evento (testes no worker e na API).
  - **Em aberto:** P9 (papel do `rule-guardian`), os textos de apoio a confirmar e o roteiro manual (T34, em `roteiro-manual.md`). Sugestão: revisão independente em sessão nova (prompt P4e de `PROMPTS.md`).
- 2026-12-11 — T34: `roteiro-manual.md` escrito (9 passos e a tabela do que anotar). **Não executado: depende do Luigi.**
- 2026-12-11 — T34: Luigi executou o roteiro manual com o Claude Code, a Claude API e o Jira reais e informou que **todo o fluxo passou e foi aprovado**. Os números da tabela do roteiro (tempo do veredito, chamadas `rule_conflict_check` por versão) não foram informados. A pedido dele, o arquivo `roteiro-manual.md` não entra no commit. A pergunta P9 (papel do `rule-guardian`) e os oito textos de apoio não tiveram resposta explícita: o fluxo foi aprovado como está implementado.
- 2026-12-11 — Revisão independente (rubrica de `docs/rubricas-revisao.md`): três bloqueios (tarefa presa em `spec_generating` sem retomada, P9 aberta com a Q6 contrariada, oito textos de apoio sem aprovação) e cinco ressalvas (veredito só sobre o `spec.md`, explicação do 422 fora do bloco de dados, `get_issue_context` lido duas vezes por geração, repositório não conferido de novo ao gravar, roteiro manual citado sem estar no repositório). Luigi pediu a correção de todos e aprovou os textos.
- 2026-12-11 — T35: P9 fechada com a recomendação (fica como está implementado; Q6 reescrita). Retomada: o comando e o step de aceite pulam o `transition_issue` com a tarefa em `spec_generating` (cenário novo "Retomar a geração interrompida"; a máquina de estados não mudou). Textos de apoio na tabela da spec, com teste em contracts e paridade domínio × contrato; o da tarefa nova incompleta passou a citar os testes esperados, agora obrigatórios no `add` (o contrato diz isso). Veredito sobre `specConflictText` (spec, critérios e tarefas novas), montado igual na API e na pré-checagem do MCP server. `RuleConflict.ruleVersion` obrigatório (some o "(v0)"). O 422 do `save_spec` mostra as explicações dentro do `dataBlock`. Contexto guardado 1 minuto no MCP server. Repositório conferido de novo na transação que grava. Testes novos escritos com o código (as mudanças corrigem comportamento já coberto): API 674, MCP server 184 (1 pulado), contracts 273, domínio 363. `pnpm lint`, `pnpm typecheck`, `pnpm contract:check` e `pnpm test` (19 de 19) passam. `pnpm test:e2e`: na primeira execução, 247 passaram e 1 falhou ("Labels de estados anteriores são removidas", RF-014: a tarefa `add` do step não tinha testes esperados); corrigido o step, RF-014 e RF-017 rodados de novo: 29 de 29. Filas do Redis do compose com 0 em espera.
- 2026-12-11 — Segunda revisão independente (rubrica de `docs/rubricas-revisao.md`): três bloqueios (o `approve` sem saída depois de "versão desatualizada"; comentário cortado antes da varredura de segredos; aviso de retomada descrito na spec e ausente no código) e ressalvas (códigos com zero à esquerda, validação de conflito sem limite por usuário, job abandonado chamando a IA e com o texto parado no Redis, recuperação do `save_spec` só no erro de rede, linha de status fora do bloco de dados, data inválida do Jira, cache do veredito na conexão do BullMQ, testes faltando). Luigi pediu a correção de todos.
- 2026-12-11 — T36: correções na ordem contrato/spec → código → testes. Contrato: padrões `^AC-[1-9][0-9]*$` e `^T-[1-9][0-9]*$` (também no `plan.json` do plugin e na rota de tarefas do plano da 013), 429 em `checkRuleConflict` e `saveSpecVersion`. Spec: texto "Limite de validações" na tabela (**a confirmar**, escrito pelo agente), entrada "Segunda revisão independente" em "Decisões registradas", P10 (comentários restritos do Jira) em aberto, sem mudança de código. ADR-0014 e `AGENTS.md` com a retirada do job, o `expiresAt` e o limite. Primeira execução de `pnpm test` com as mudanças: 1 falha em `workflow-queue.test.ts` (o job da entrada na pipeline, da 010, também era retirado da fila ao estourar o prazo e quebrava a deduplicação por dev); a retirada passou a valer só para os jobs da spec (`removeOnTimeout`), e a API rodou de novo: 676 de 676. Contagens: domain 363, contracts 274, ai 107, integrations 176, config 31, db 349, rules 57, knowledge 49, worker 147, api 676, mcp-server 188 (1 pulado, o mesmo de antes), web 47. `pnpm lint`, `pnpm typecheck` (18 de 18) e `pnpm contract:check` passam. `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`: 248 de 248, com o worker do compose parado; filas `conflicts`, `rules` e `knowledge` do Redis do compose com 0 em espera. Dois nits da revisão ficaram como estão, de propósito: `markdownSections` descartando subseções `###` ficou como está (é a mesma leitura da DoR, e mudar um lado só quebra a paridade), e o cabeçalho do bloco no relatório de conflito também (a spec permite o bloco).
- 2026-12-11 — Terceira revisão independente (rubrica de `docs/rubricas-revisao.md`): um bloqueio, `externallyUpdatedSinceSpec` verdadeiro logo depois do `save_spec` com o Jira real (o `updated` do Jira muda na troca de status e labels da nossa sincronização, e o `/issue-pilot:list` gravava esse valor em `external_updated_at`). Ressalvas registradas na revisão, sem mudança: texto julgado do `save_spec` sem teto próprio, veredito descartado inteiro quando o modelo repete uma regra, jobs iguais em paralelo pagando duas vezes, `restore_spec` no `allowed-tools` do `approve`, `feedbackId` sem conferência, cenários de aceite que conferem a fixture.
- 2026-12-11 — T37: ordem spec → contrato (`modelo-de-dados.md`, descrição de `externallyUpdatedSinceSpec` no `openapi.yaml`) → testes → código. Antes da correção, falharam pelo motivo esperado: o teste novo do fake (`updatedAt` não mudava na transição) e os três do worker (a data da edição andava com status, labels e responsável). Migração `0018` aplicada, revertida (`pnpm db:migrate:down`) e aplicada de novo. Depois: worker 150 (eram 147), integrations 177 (eram 176), as demais contagens iguais à T36; `pnpm lint`, `pnpm typecheck` (18 de 18), `pnpm contract:check` e `pnpm test` passam; `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`: 248 de 248, com o worker do compose parado; filas `conflicts`, `rules` e `knowledge` do Redis do compose com 0 em espera.
- 2026-12-11 — T38: ordem spec (decisões e a linha "Pasta da spec fora do repositório", a confirmar) → contrato (`saveSpecVersion` com 422 `SpecRejected` e a recusa por pendência na descrição) → testes → código. Antes da correção, falharam pelo motivo esperado: o `save_spec` com repositório sem `CLAUDE.md` respondia 201; `localOutsideRepository` não existia; o `approve` dava divergência com BOM ou quebra final no `spec.md`; a gravação seguia a junção para fora da pasta temporária. O teste do arquivo-link (não pasta) só roda fora do Windows (criar link de arquivo pede privilégio lá); o da pasta usa junção e roda em todos. Depois: api 677 (eram 676), mcp-server 193 e 2 pulados (eram 188 e 1; o novo pulado é o do arquivo-link no Windows), as demais iguais à T37; `pnpm lint`, `pnpm typecheck`, `pnpm contract:check` e `pnpm test` passam; `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`: 248 de 248, com o worker do compose parado; filas `conflicts`, `rules` e `knowledge` com 0 em espera.
- 2026-12-11 — T39: Luigi aprovou os dois textos "a confirmar" e a recomendação da P10. Ordem spec (P10 fechada, decisão registrada, textos marcados como aprovados) → contrato (descrição de `comments` no `IssueContext`) → teste → código. Antes da correção, o teste novo do adapter falhou pelo motivo esperado (os comentários com `visibility` de papel e de grupo vinham junto); depois, integrations 178 (eram 177), as demais contagens iguais à T38; `pnpm lint`, `pnpm typecheck` (18 de 18), `pnpm contract:check` e `pnpm test` (19 de 19) passam. O e2e não rodou de novo (nenhum cenário depende de comentário restrito). O fake não tem comentário restrito (os comentários dele são os da própria integração), então o filtro só tem teste no adapter real; o formato de `visibility` no Jira real (`{ type, value, identifier }`) é o da documentação, não foi conferido com um comentário restrito de verdade.
