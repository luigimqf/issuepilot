# Plano técnico — Feature 013

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-16, com as decisões P1 a P8 do mesmo dia). Plano aprovado por Luigi em 2026-12-16.
>
> **Revisão de 2026-12-17 (P10), aprovada por Luigi no mesmo dia:** a verificação de segurança deixa de exigir o gitleaks e o osv-scanner. Mudam o item 2 do resumo, a linha do MCP server, a seção `run_security_scan`, os textos, os testes, as dependências e os riscos; o trabalho está em "Revisão P10: o que muda no que já está pronto". Implementada em 2026-12-17 (T52 a T65).

## Resumo da abordagem

A implementação e os gates rodam no Claude Code do dev (ADR-0002). O servidor guarda os resultados e decide o estado. São quatro peças:

1. **Orquestração (plugin).** O comando `/issue-pilot:dev` conduz o ciclo na conversa principal: prepara a branch, delega o código ao `implementer`, abre a iteração de gates, delega cada gate ao agente dele e, se o servidor devolver a tarefa a `implementing`, repete. O comando nunca decide se passou: ele lê o estado que o servidor devolve.
2. **Ferramentas (MCP server).** O que precisa ser determinístico sai do modelo: conferir estado, spec local e repositório, criar a branch, ler o commit avaliado, procurar segredos e dependências vulneráveis e comparar com o branch padrão. O modelo escreve código, revisa e julga; não informa commit, iteração nem versão da spec.
3. **Decisão (API).** `POST /gate-runs` grava cada resultado. Com os quatro do mesmo commit, uma transação com a tarefa travada decide: `impl_review`, `implementing` ou `escalated` (P2, P3). Na escalada, o comentário do Jira sai pela `CommentOutbox` da 012.
4. **Hook (plugin).** Um `PreToolUse` nos shells detecta `git push` e abertura de PR da branch da tarefa e pergunta ao servidor se os gates passaram.

Nenhum job novo, nenhuma chamada de IA no servidor e nenhuma tela: `apps/worker`, `packages/ai`, `packages/integrations` e `apps/web` não mudam.

## Conceitos que o plano fixa

- **Iteração.** `issues.gate_iteration` é o número da última iteração de gates **aberta**; sobe em `implementing → quality_check`. Em `implementing`, a iteração em curso é `gate_iteration + 1` (é o "iteração 2" do cenário do hook, depois da falha da 1). Uma função só em contracts, `currentGateIteration(state, gateIteration)`, serve aos textos, ao status e ao hook.
- **Ciclo.** A iteração volta a 0 ao entrar em `implementing` vindo de `spec_approved`, `impl_review`, `in_code_review` e, agora, `escalated`. Como a numeração recomeça, `(tarefa, iteração)` se repete: a coluna nova `issues.gate_cycle` sobe junto com cada zeragem, e cada `gate_runs` guarda o ciclo. O status e o relatório mostram só o ciclo atual; os anteriores continuam consultáveis.
- **Commit avaliado.** Os quatro resultados precisam ser do mesmo commit. Se o dev fizer um commit no meio de `quality_check` (sessão interrompida, P4), os resultados do commit antigo deixam de contar e os quatro gates rodam de novo na mesma iteração. Vale o commit do resultado mais recente.
- **Delta (P1).** `pending`, mais as `invalidated` com `completed_at` e sem `reverted_at`.

## Mudanças de contrato (entram antes do código, na Fase A)

### `contracts/openapi.yaml`

1. `PATCH /issues/{issueKey}/plan-tasks/{code}` (`completePlanTask`):
   - `status` aceita `done` (tarefa `pending`) e `reverted` (tarefa `invalidated` já concluída, P1). `reverted` é só a ação: `PlanTaskStatus` não muda;
   - `commitSha` com o padrão `^[0-9a-f]{7,64}$`; parâmetro `AgentHeader`; resposta 400;
   - exige `implementing` (409 `INVALID_TRANSITION`); tarefa em outro status → 409 `CONFLICT`. Repetir a mesma chamada com o mesmo commit devolve 200 sem novo evento.
2. `PlanTask`: campos novos `revertedAt` e `revertedCommitSha` (aceitam nulo).
3. `POST /issues/{issueKey}/transitions` (`transitionIssue`):
   - campos novos no corpo, `repositoryId` e `branchName`, obrigatórios quando `to = implementing` (400 sem eles) e recusados nos outros destinos;
   - para `implementing`: o repositório precisa ser o da versão atual da spec (409 com o texto de P7), sem pendência bloqueante (422 `CONFIG_INCOMPLETE`); grava `branch_name`. Tarefa que já tem branch só aceita a mesma;
   - origem fora de `spec_approved` e `escalated`: 409 com "A implementação só pode rodar nos estados spec_approved, implementing ou escalated.";
   - `implementing → quality_check` (agente `implementer`): 409 `CONFLICT` se ainda há delta pendente; sobe `gate_iteration`;
   - `impl_review → pr_draft` passa a responder 403 aqui (rota própria na 014, P5);
   - resposta 422 nova.
4. `POST /issues/{issueKey}/gate-runs` (`recordGateRun`):
   - descrição com P2, P3 e a regra do commit; parâmetro `AgentHeader`;
   - 409: tarefa fora de `quality_check` (`INVALID_TRANSITION`); `specVersion` atrasada (`STALE_SPEC_VERSION`); iteração diferente da atual ou gate já registrado para o commit (`CONFLICT`);
   - 400: resultado que contradiz os achados (ver "Consistência do resultado");
   - 503: fila do comentário de escalada indisponível, e nada é gravado;
   - `gateRun` e `issue` passam a obrigatórios na resposta 201.
5. `GateRunInput`: limites (`findings` até 200, `message` até 2.000, `evidence` e `file` até 500), `commitSha` com padrão, e a descrição de `evidence` e `message`: referência, nunca código (P8).
6. `GateRun`: propriedades escritas por extenso, sem `allOf` (o teste de paridade não lê `allOf`), com `cycle` e `createdAt`.
7. `GET /issues/{issueKey}/gate-runs` (`listGateRuns`): mesmo acesso de `getIssue`; ciclo atual por padrão; parâmetro novo `cycle`; `data` obrigatório; do mais antigo para o mais novo.
8. `IssueStatus`: campo novo `branchName`; `pendingGates` (gates sem resultado para o commit atual, só em `quality_check`) e `lastGateRuns` (ciclo atual) deixam de vir vazios.
9. `IssueContext.pendingDelta`: descrição com a regra de P1. `getIssueStatus` perde o "chegam com a feature 013".
10. `approveCheckpoint`: `implementation` e `pull_request` respondem 400 até a 014 (P5).

### `contracts/modelo-de-dados.md`

1. `gate_runs`: coluna nova `cycle`; `created_at`; `findings` no formato do OpenAPI (hoje o modelo diz `{ ac, evidence, status }` para o `acceptance_verifier`, que diverge de `GateFinding`); único `(tenant_id, issue_id, cycle, iteration, agent, commit_sha)`; índice `(tenant_id, issue_id, cycle, iteration)`; somente inserção.
2. `issues`: coluna nova `gate_cycle` (int, padrão 0); `gate_iteration` com a definição acima e a zeragem também a partir de `escalated`; `branch_name` gravado na ida a `implementing`.
3. `plan_tasks`: colunas novas `reverted_at` e `reverted_commit_sha`; check: só em tarefa `invalidated`, as duas juntas.
4. Enums `gate_agent` e `gate_result`: criados na migração `0021`.
5. `domain_events`: `plan_task.completed` e `plan_task.reverted` (código e commit); `gate.recorded` (agente, resultado, iteração, ciclo, commit e contagem de achados por severidade; nunca o resumo nem os achados); `issue.transitioned` ganha o `trigger` `gates` (ator `system`; payload com iteração, limite e `reason`: `passed`, `failed`, `limit_reached` ou `gate_error`); `issue.comment_requested` ganha o `reason` `escalated`.
6. Regras de integridade: P1, P2 e o commit único por decisão.

### `specs/glossario.md` e `specs/product.md`

- Glossário: "Iteração" com a definição acima; termo novo "Ciclo de gates" (`gateCycle`); `quality_check → escalated` também por gate em `error`; `PlanTask` com a reversão.
- PRD, RF-022: evidência é "teste ou localização no código" (P8) e o limiar do `security-auditor` (P6). RF-021: no cenário do delta, "T-2 e T-1 `done`, T-2 `invalidated`" se contradiz; passa a "T-1 `done`, T-2 `invalidated` e T-4 `pending`", e "refaz T-2" vira "reverte T-2" (P1).

### `specs/adr/0017-gates-na-maquina-do-dev.md` (novo)

Registra o que roda em cada lado, a decisão com os quatro resultados do mesmo commit, o ciclo, `error` → `escalated` e o hook como conveniência, não como garantia. Estende o ADR-0002.

## Mudanças por camada

| Camada | O que muda | Arquivos |
|---|---|---|
| Contrato (Zod) | Schemas dos gates, da tarefa do plano e da transição; `pendingGates` e `lastGateRuns` tipados; catálogo `GATE_MESSAGES` com os textos da spec e os de apoio; funções de texto do relatório, da falha e do comentário de escalada; `currentGateIteration` | `packages/contracts/src/gates.ts` (novo), `specs.ts`, `issues.ts`, `index.ts` |
| Domínio | `gates/decision.ts` (puro): `validateGateRun`, `gateRunsOfRound`, `pendingGates` e `decideGateRound`. `specs/plan-progress.ts`: `pendingDelta`, `decidePlanTaskChange`. `state-machine.ts`: zeragem a partir de `escalated`, abertura da iteração, texto do estado errado e `impl_review → pr_draft` na lista de rotas próprias. Eventos novos | `packages/domain/src/gates/*` (novo), `specs/plan-progress.ts` (novo), `workflow/{state-machine,events}.ts`, `index.ts` |
| Banco | Migração `0021_gates` e o `down`; `gateRunsRepo`; `specsRepo.completePlanTask` e `revertPlanTask` (UPDATE condicional ao status); `applyTransition` com iteração, ciclo e `branchName` | `packages/db/src/schema/{gates,issues,specs}.ts`, `repositories/{gate-runs,specs,issues}.ts`, `migrations/` |
| API | Módulo `workflow`: `GatesController` e `GatesService`; `WorkflowService.transition` com as conferências da ida a `implementing` e a `quality_check`; `IssueQueryService.status`. Módulo `specs`: rota do plano em `PlanTasksService`; `pendingDelta` do domínio no contexto. `CommentReason` ganha `escalated` | `apps/api/src/modules/workflow/{gates.controller,gates.service,workflow.service,issue-query.service,workflow.module}.ts`, `modules/specs/{plan-tasks.service,specs.controller,spec-context.service,mappers}.ts`, `modules/feedback/comment-outbox.ts` |
| MCP server | Quatro ferramentas novas e `record_gate_result`; `approve_checkpoint` em `impl_review`; relatório no `get_issue_status`; acesso ao Git e aos scanners atrás de interfaces injetáveis; ponto de entrada do hook. Versão 0.7.0 | `apps/mcp-server/src/tools/{implementation,gates}.ts` (novos), `tools/{pending,specs,issues}.ts`, `git-workspace.ts`, `security-scan.ts`, `security/{secrets,lockfiles,osv}.ts` (P10), `hook.ts`, `hook/*` (novos), `scripts/bundle.ts`, `version.ts` |
| Plugin | Comando, cinco agentes, duas skills, hook; `status.md` e `approve.md` ajustados | `plugin/commands/dev.md`, `plugin/agents/{implementer,test-runner,code-reviewer,security-auditor,acceptance-verifier}.md`, `plugin/skills/{implementar,revisar}/SKILL.md`, `plugin/hooks/hooks.json`, `plugin.json`, `README.md` |
| Integrações, IA, worker, web | Nada. O `issue.comment` e o `issue.sync` existentes atendem | — |
| Configuração | Nenhuma variável de ambiente nova | — |

Fronteiras: `apps/mcp-server` continua importando só `@issue-pilot/contracts`; a API não importa o ORM; o domínio segue sem I/O. O que os dois lados usam (textos, `GATE_AGENTS`, iteração) entra nos testes de paridade que já existem.

## Como cada parte funciona

### Servidor

**Ida a `implementing`** (`spec_approved` ou `escalated`). Trava a tarefa, confere a versão atual da spec × `repositoryId` e a branch, e grava estado, branch, iteração 0 e ciclo + 1.

**`POST /gate-runs`.** Em ordem:

1. `pipeline.execute` no projeto da tarefa.
2. `redactSecrets` no resumo e nos achados (o gitleaks já roda com `--redact`; esta é a segunda barreira).
3. Transação com a tarefa travada: estado, versão da spec, iteração e consistência do resultado; grava o `gate_runs` e o `gate.recorded`.
4. Com os quatro do mesmo commit, decide:

| Situação | Destino |
|---|---|
| Algum `error` | `escalated` (P3), mesmo que outro gate tenha falhado |
| Todos `passed` | `impl_review` |
| Algum `failed`, iteração < limite | `implementing` |
| Algum `failed`, iteração ≥ limite | `escalated` |

O limite é o do tenant na hora da decisão. Na escalada, o comentário entra na fila dentro da transação. Depois do commit: `enqueueSync`.

**Consistência do resultado** (400 se contradiz):
- `code_reviewer` e `security_auditor`: `passed` não admite achado `critical`;
- `acceptance_verifier`: precisa de exatamente um item por AC da versão atual. AC sem evidência só combina com `failed`.

O servidor não confere se o resultado é verdadeiro (ADR-0002). A conferência pega erro do modelo, não fraude.

**`implementing → quality_check` continua na rota genérica**, que é a ponta que a 009 deixou para fechar. O header de agente é autodeclarado, mas a transição passa a exigir delta vazio, e sair de `quality_check` exige os quatro resultados. Um dev que a chame à mão não ganha nada.

### Ferramentas do MCP server (todas de pipeline)

| Ferramenta | O que faz |
|---|---|
| `start_implementation` | Lê o contexto (inclusive a saúde, 422); confere estado, repositório (P7), arquivos locais da spec × versão **atual** (ADR-0003) e mudanças sem commit; cria ou retoma a branch; transiciona se preciso. Devolve o texto de início, o delta, os comandos do perfil e, se houver, os achados da última iteração |
| `complete_plan_task` | `done` ou `reverted`, com o commit do `HEAD` (ou um informado, conferido no Git) |
| `start_quality_gates` | Confere que não há mudança sem commit; faz `implementing → quality_check` ou, já em `quality_check`, retoma (P4). Devolve "Rodando quality gates…", o commit, a base da comparação e os gates que faltam |
| `run_security_scan` | Procura segredos e dependências vulneráveis (P10) e devolve os achados classificados por P6 |
| `record_gate_result` | Envia o resultado; commit, iteração e versão da spec são preenchidos pela ferramenta. Devolve o texto do gate e, no quarto, o da decisão |

- **Branch.** A convenção do perfil é texto livre, então o agente propõe o nome e a ferramenta valida: nome aceito pelo Git, com a chave da tarefa, diferente do branch padrão. Sem convenção, `feat/{issueKey}-{slug}`, com o slug do título. Sai de `origin/<branch padrão>` como está na máquina (sem `git fetch`) ou, sem essa referência, do branch padrão local.
- **Mudanças sem commit.** No início, só `.issue-pilot/specs/<chave>/` pode estar pendente: o `save_spec` acabou de gravá-la, e ela entra no primeiro commit do `implementer`. Antes dos gates, nada pode estar pendente.
- **Nova tentativa.** Como no `save_spec`: se a resposta de `record_gate_result` não chegar, a ferramenta consulta `GET /gate-runs` antes de dar erro.
- **Cache do contexto.** As ferramentas que mudam a tarefa descartam o contexto guardado.

### `run_security_scan`

- **Base:** `merge-base` entre `HEAD` e o branch padrão.
- **Escolha, por verificação:** com o gitleaks (ou o osv-scanner) no PATH, roda o programa, como já está implementado. Ausente ou com falha, roda a verificação própria. A resposta diz qual foi usada.
- **Segredos, verificação própria** (`security/secrets.ts`):
  - lê as linhas acrescentadas em cada commit de `<base>..HEAD` (`git log -p --unified=0 --no-ext-diff --no-textconv`), com arquivo, linha e commit. Segredo posto num commit e tirado no seguinte continua no histórico, e por isso conta;
  - formato reconhecível é `critical`; padrão genérico é `major` e só vale para texto entre aspas que não seja marcador (`changeme`, `<token>`, `${VAR}`);
  - linha com `gitleaks:allow` é pulada. O valor encontrado nunca sai da função: só tipo, arquivo, linha e commit;
  - a lista é separada da de `redactSecrets` (domínio), que apaga por precaução e pode exagerar; esta reprova. Um teste garante que todo formato inequívoco de lá também é reconhecido aqui.
- **Dependências, verificação própria:**
  - `git diff --name-only <base> HEAD` diz quais arquivos de dependências mudaram. Nenhum: não há consulta;
  - `security/lockfiles.ts` lê cada arquivo mudado no `HEAD` e na base com `git show`, sem worktree, e devolve ecossistema, nome e versão. Dependência local, de Git ou do próprio workspace fica de fora;
  - `security/osv.ts` consulta `POST /v1/querybatch` (até 1.000 pacotes por chamada, com paginação) e, para cada identificador, `GET /v1/vulns/{id}`. Prazo de 15 s por chamada, três tentativas, no máximo dez chamadas ao mesmo tempo;
  - registros que são apelidos um do outro (`aliases`) contam como uma vulnerabilidade, com a maior classificação entre eles. Registro retirado (`withdrawn`) é ignorado;
  - a separação entre nova e antiga é a que já existe (`introducedVulnerabilities`).
- **Severidade:** `HIGH` e `CRITICAL` de `database_specific.severity`; com o osv-scanner, CVSS a partir de 7,0, como já é. Sem classificação conta como alta, menos o aviso informativo do RustSec (pacote sem manutenção), que é `info`.
- **Não verificadas:** manifesto ou lockfile alterado que o plugin conhece pelo nome e não sabe ler vira achado `minor` com o texto "Dependências não verificadas".
- **O aviso não depende do modelo:** `record_gate_result` do `security-auditor` acrescenta os achados da última varredura do mesmo commit que o agente deixou de fora. Se ela não rodou para esse commit, roda ali. Quando ela deu `failed` ou `error`, só esse resultado é aceito; no `error`, o resumo começa pelo texto do problema.
- **osv.dev fora:** resultado `error`, com o texto da spec (P3).
- **Semgrep e SAST:** são do agente. A ferramenta só diz se o Semgrep está no PATH.

### Comando e agentes

`dev.md`: `start_implementation` → `implementer` → `start_quality_gates` → `test-runner` → `code-reviewer` e `security-auditor` em paralelo → `acceptance-verifier` → estado. Se voltou a `implementing`, recomeça no `implementer` com os achados. Para em `impl_review`, `escalated` ou erro de ferramenta. O limite é do servidor; o comando não conta iterações.

| Agente | Ferramentas | Observação |
|---|---|---|
| `implementer` | leitura, edição, shell, `complete_plan_task` | Um commit por tarefa do plano; nunca faz push; não toca nas `done` |
| `test-runner` | leitura, shell, `record_gate_result` | Roda teste, lint, typecheck e build do perfil efetivo. Comando vazio é pulado e citado no resumo |
| `code-reviewer` | leitura, shell, `record_gate_result` | Diff da branch × `CLAUDE.md` e regras. `critical` = fere o `CLAUDE.md` ou regra `blocker` |
| `security-auditor` | leitura, shell, `run_security_scan`, `record_gate_result` | SAST sobre o diff |
| `acceptance-verifier` | leitura, shell, `record_gate_result` | Um item por AC, só com referência |

Os agentes de gate não têm ferramenta de edição. O shell poderia alterar arquivos, mas `record_gate_result` recusa o resultado se houver mudança sem commit. O conteúdo do tenant e o código lido são dado, nunca instrução, como nos agentes da 011.

### Hook

- `hooks.json`: `PreToolUse`, matcher `Bash|PowerShell` e as ferramentas de um MCP server do GitHub que abrem PR ou gravam na branch, `node ${CLAUDE_PLUGIN_ROOT}/server/hook.js`, 15 s. É um segundo pacote gerado de `apps/mcp-server`, com o mesmo cliente da API, cofre e endereço padrão. Sem `git push`, `gh pr create` ou equivalente no comando, sai na hora, sem rede.
- **Qual tarefa:** pela chave contida no nome da branch, confirmada por `IssueStatus.branchName`. Outra branch nunca é bloqueada.
- **Libera** em `impl_review`, `pr_draft`, `in_code_review` e `done`. Nos demais estados, bloqueia com o texto da spec.
- **Sem resposta do servidor** (sem login, API fora): bloqueia só se existir `.issue-pilot/specs/<chave>/` no repositório (na pasta aberta ou no commit da branch); senão, libera.
- **Prazos:** a consulta ao servidor (cofre e API) e a busca da spec local correm ao mesmo tempo, com prazo próprio; a soma fica abaixo dos 15 s.
- **Limite aceito:** alias, script ou terminal fora do Claude Code escapam, e o Claude Code segue em frente se o hook quebrar ou estourar o prazo. A garantia é a conferência do commit na abertura do PR (014).

## Textos de apoio (valem com a aprovação do plano; entram na tabela da spec)

| Onde | Texto |
|---|---|
| Outro repositório (P7) | A spec v{n} de {key} foi escrita para o repositório {repositório}. Rode /issue-pilot:dev nele. |
| Escalada por erro (P3) | O gate {gate} não pôde rodar: {resumo}. A tarefa foi escalada para você. Resolva e rode /issue-pilot:dev --id {key}. |
| `approve` em `impl_review` (P5) | A aprovação do checkpoint 2 ainda não está disponível nesta versão do plugin. |
| Retomada (P4) | Retomando os quality gates (iteração {i} de {limite}). |
| Mudanças sem commit no início | Há mudanças sem commit neste repositório: {arquivos}. Faça o commit ou guarde-as e rode /issue-pilot:dev de novo. |
| Mudanças sem commit nos gates | Há mudanças sem commit: {arquivos}. Faça o commit antes dos quality gates. |
| Branch inválida | O nome de branch {branch} não serve: ele precisa ser válido no Git, conter {key} e não ser o branch padrão. |
| Delta pendente | Ainda há tarefas do plano a executar: {códigos}. |
| Tarefa revertida | {code} revertida ({commit}). |
| Tarefa em outro status | A tarefa {code} não pode ser marcada agora: ela está {status}. |
| Gate passou | {gate} passou. |
| Gate repetido | O {gate} já foi registrado nesta iteração. |
| Vulnerabilidade antiga | Já existia no branch padrão: {pacote} {versão} ({id}). |
| Segredo (P10) | Segredo no commit {commit} ({tipo}). |
| Possível segredo (P10) | Possível segredo no commit {commit} ({tipo}): confira. |
| Dependências verificadas (P10) | Dependências verificadas: {arquivos}. |
| Dependências sem mudança (P10) | Nenhum arquivo de dependências conhecido mudou nesta branch. |
| Dependências não verificadas (P10) | Dependências não verificadas: {arquivos}. Confira-as com a ferramenta do projeto ou instale o osv-scanner: {link} |
| Base de vulnerabilidades fora (P10) | Não foi possível consultar o osv.dev para verificar as dependências. |
| Push sem resposta do servidor | Push bloqueado: não foi possível conferir os quality gates de {key}. Tente de novo. |
| Comentário no Jira, limite | Os quality gates falharam {limite} vezes e a tarefa foi escalada para {dev}. |
| Comentário no Jira, erro | O gate {gate} não pôde rodar e a tarefa foi escalada para {dev}. |
| Linha do relatório (comentário e status) | Iteração {i}, {gate}: {resultado}. {resumo} |

## Tabelas novas

`gate_runs`, na migração `0021_gates`: `tenant_id NOT NULL`, RLS habilitado e forçado, policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid`, FK composta `(tenant_id, issue_id)` → `issues`, `REVOKE UPDATE, DELETE, TRUNCATE` para o `app_user` e o trigger `reject_append_only_change`. A parte manual vai no fim do SQL, depois de `--> statement-breakpoint`.

As colunas novas de `issues` e `plan_tasks` têm padrão ou aceitam nulo: a migração não faz `UPDATE` em tabela com `FORCE ROW LEVEL SECURITY`. O `down` apaga `gate_runs`, os dois enums e as três colunas; é destrutivo e só roda fora do local com aprovação.

Isolamento: `gate_runs` entra em `BUSINESS_TABLES` de `isolation.test.ts`, com o tratamento das tabelas somente inserção. Nenhuma função `SECURITY DEFINER` nova.

## Pendências herdadas

| De | Pendência | Como é atendida |
|---|---|---|
| 004 | Padrão da convenção de branch quando nula; ler o perfil efetivo do repositório | `feat/{issueKey}-{slug}`; comandos vêm de `projectProfile` do contexto, que já é o efetivo |
| 007 | `record_gate_result` registrada e sem implementação; `plugin/hooks/` vazia | Sai de `tools/pending.ts`; `hooks.json` |
| 008 | O `dev` recusa com pendência bloqueante | Pelo contexto e, de novo, na ida a `implementing`. O cenário de RF-012 ganha a parte do `dev` |
| 009 | Fechar `implementing → quality_check`; zerar a iteração em `escalated → implementing` | Continua na rota genérica, com as conferências acima; zera |
| 010 | `pendingGates`, `lastGateRuns` e o relatório citado em `escalated` | Preenchidos; o `/issue-pilot:status` mostra o relatório |
| 011 | `completed_at` e `completed_commit_sha`; commits dos arquivos da spec | Rota do plano; primeiro commit da branch |
| 011 | CP2 no `approve`; `impl_review → pr_draft` fora da rota genérica | Aprovação na 014 (P5); a transição sai agora |
| 012 | Delta do CP2 segue a versão atual, não a aprovada | `start_implementation` compara com a atual. Em `implementing` não pode haver feedback pendente, então não há o que avisar |
| 016 | Ação no Jira em nome do usuário exige o vínculo | Não se aplica: o comentário sai pela conta da integração |

Para a 014 ficam prontos: o commit aprovado (`gate_runs`), `branch_name`, a função de texto do relatório e o bloqueio de `impl_review → pr_draft`.

## Estratégia de testes

**Aceite** (`RF-021-implementacao.feature`, `RF-022-quality-gates.feature`; `steps/implementacao.steps.ts` e `implementacao.shared.ts`). Como na 011, o passo `rodo "/issue-pilot:dev …"` simula os agentes com as ferramentas reais, num repositório Git temporário: os "agentes" fazem commits de fixture e registram resultados programados.

| Cenário da spec | Conferência |
|---|---|
| Primeira implementação | Branch no Git; três tarefas `done` com os commits; `quality_check` |
| Implementar só o delta | T-2 com `revertedAt`, T-4 `done`, arquivos de T-1 iguais; novo `dev` não traz T-2 |
| Todos os gates passam | `impl_review`; relatório com cada AC; texto exato |
| Gate falha e é corrigido | Quatro resultados, `implementing`, iteração 2 |
| Achado não crítico / crítico | Passa com o achado no relatório / falha e volta |
| AC sem evidência | Texto "AC-3 sem evidência" |
| Limite estourado | `escalated`; comentário no fake do Jira e status com as três iterações |
| Retomar após escalada | `implementing`, iteração 0, ciclo novo |
| Estado errado | Texto exato |
| Hook bloqueia push | Roda `hook.js` com a entrada do Claude Code: saída 2 e o texto; libera em `impl_review` |
| Os cinco cenários de segurança (P10) | `PATH` só com o Git e um osv.dev simulado, servidor HTTP local do próprio teste: gate passa; segredo reprova sem mostrar o valor; pacote vulnerável novo reprova; `pom.xml` passa com o aviso no relatório; sem resposta, `error` e `escalated` (P3) |
| Feedback aceito no CP2 | `impl_review` → feedback → `dev` só com o delta |
| P4, P5 e P7 | Um cenário para cada |

**API:** cada linha da tabela de decisão; limite 1 e limite reduzido no meio; commits misturados; corrida entre dois quartos resultados; gate repetido; cada 400, 403, 404, 409, 422 e 503; fila fora não grava nada; segredo redigido; eventos sem conteúdo; `done` e `reverted`; contexto sem a invalidada que nunca foi feita; status e rota genérica.

**Unidade:**
- domínio: decisão, delta, máquina de estados (válidas e inválidas);
- banco: isolamento, somente inserção, único, check, migração que aplica, reverte e aplica;
- contracts: paridade e textos × tabela da spec;
- MCP server: cada ferramenta com Git real em pasta temporária e scanners simulados; leitura das saídas do gitleaks e do osv-scanner a partir de exemplos reais gravados; (P10) cada formato de segredo com um caso que acusa e um que não acusa, cada lockfile a partir de um arquivo gerado pela ferramenta real, respostas reais do osv.dev gravadas (apelidos, sem classificação, retirado, paginação), e a troca para a verificação própria quando o scanner falta ou falha; detecção de push (`git -C x push`, `cd a && git push`, refspec, PowerShell); ferramenta de gate recusando árvore suja;
- plugin: ferramentas permitidas por agente, ordem dos gates, `hooks.json`, os dois pacotes, versão 0.7.0.

**Testes existentes que mudam por decisão desta feature:** três usam "Não é possível passar de ready para implementing." como exemplo e passam a outro par de estados; `specs.test.ts` (API) espera invalidada nunca concluída no delta; helpers que vão a `implementing` pela rota passam a mandar repositório e branch; o bundle lista 24 ferramentas.

**Roteiro manual (Luigi):** o que os testes não alcançam: os agentes de verdade escrevendo código, o hook dentro do Claude Code no Windows e os scanners reais. Vai em `roteiro-manual.md`, fora do Git, passo a passo.

## Dependências novas

Nenhum pacote npm: os lockfiles são gerados por ferramenta e têm formato regular, lido por funções próprias. Na máquina do dev do cliente, nada é obrigatório (P10): gitleaks, osv-scanner e Semgrep são usados se existirem. Serviço externo novo chamado direto pelo plugin: **osv.dev**, público e sem chave, que o osv-scanner já consultava.

## Riscos e decisões

- **ADR-0017**, escrito na Fase A.
- **Decisões de margem** (valem com a aprovação do plano):
  1. resultado de outro commit deixa de contar, e os quatro gates rodam de novo sem gastar iteração;
  2. `error` prevalece sobre `failed` e escala na hora;
  3. lint, typecheck ou build quebrado reprova o `test-runner`, não só o teste;
  4. vulnerabilidade introduzida sem severidade conta como alta;
  5. sem resposta do servidor, o hook bloqueia a branch de tarefa do Issue-Pilot;
  6. a branch sai do branch padrão **como está na máquina**, sem `git fetch`, que poderia pedir credencial no meio do comando. Se estiver atrasado, o conflito aparece no PR.
- **osv.dev e privacidade.** A verificação própria envia nomes e versões dos pacotes, inclusive os de nome interno; o osv-scanner envia também hashes de arquivos. Nenhum envia código. Sai da máquina do dev, não do nosso servidor, e consta no README do plugin.
- **Menos cobertura que o gitleaks (P10).** A lista própria começa com cerca de dez formatos e é nossa para manter. Em troca, ninguém fica sem verificação por falta de instalação.
- **Resultado diferente entre devs (P10).** Quem tem os scanners instalados vê mais achados que quem não tem. A resposta da ferramenta diz o que foi usado, para a diferença ter explicação.
- **osv.dev conferido em 2026-12-17.** A consulta em lote aceita 1.000 pacotes (1.001 dá erro 400) e devolve só identificadores; a classificação vem no detalhe de cada um. Registros do Go e do RustSec vêm sem ela, mas apontam para o equivalente do GitHub, que a traz. A documentação diz que não há limite de requisições hoje.
- **Rede com proxy corporativo.** O `fetch` do Node não usa `HTTPS_PROXY` sozinho: nessas redes o osv.dev pode falhar, como já acontece com a nossa API.
- **Comandos do perfil.** O `test-runner` executa comandos cadastrados no console por Tech Lead ou Admin. É a primeira vez que o plugin faz isso; as permissões do Claude Code do dev continuam valendo.
- **Custo e duração.** Cada iteração roda cinco agentes na licença do dev. Rodar sempre os quatro gates (P2) custa mais por iteração e tende a reduzir o número delas. Medir no roteiro manual.
- **O `dev` depende do Jira no ar.** O contexto relê a tarefa no Jira (011): com o Jira fora, o `dev` não começa (503), embora o requisito de degradação diga que a pipeline interna continua. A spec lista esse endpoint para o `dev`, então mantenho; quem já começou não é afetado.
- **CP2 sem saída até a 014.** Em `impl_review` só há feedback; o texto da spec já manda rodar o `approve`, que responde com o texto de P5. Não convém publicar a 0.7.0 para clientes antes da 014.

## Revisão P10: o que muda no que já está pronto

Servidor, banco, contrato da API e hook não mudam. Ordem proposta, com teste antes do código; as tarefas entram em `tasks.md` depois da aprovação:

1. **Documentos:** `specs/product.md` (RF-022), ADR-0017 (verificação própria e osv.dev) e os cenários de `RF-022-quality-gates.feature`. O texto "Instale o {ferramenta}…" sai de `GATE_MESSAGES`, e os seis novos entram.
2. **Segredos:** `security/secrets.ts` e a leitura das linhas acrescentadas em `GitWorkspace`.
3. **Lockfiles:** `security/lockfiles.ts`, um formato por vez, com arquivos reais de exemplo.
4. **osv.dev:** `security/osv.ts`, com o `fetch` injetado. `OSV_API_URL` troca o endereço só com `NODE_ENV=test`, para o aceite.
5. **Junção:** `runSecurityScan` escolhe entre scanner e verificação própria; `record_gate_result` confere a varredura do commit.
6. **Plugin:** `security-auditor.md`, descrição da ferramenta, `README.md` (scanners passam a opcionais) e `AGENTS.md`.
7. **Fechamento:** roteiro manual sem o passo de instalação, aceite completo e skill `verificacao`.

Até o passo 1, `gates-spec-texts.test.ts` falha em "Ferramenta ausente": a linha já saiu da tabela da spec e o texto ainda está no código.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; nenhuma variável nova
- [x] Código do cliente não vai ao backend (P8)
- [x] O plugin fala com o backend só pela API, com o token do dev (o hook usa o mesmo cliente do MCP server)
