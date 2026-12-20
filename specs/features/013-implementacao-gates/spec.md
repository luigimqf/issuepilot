# Feature 013 — Implementação incremental, quality gates e checkpoint 2

- **Requisitos do PRD:** RF-021, RF-022 (e a revisão do CP2)
- **Status:** concluída em 2026-12-17, com a verificação de segurança sem instalação (P10) e a correção da mudança de escopo recusada (Fase G); roteiro manual aprovado em 2026-12-17
- **Aprovada por / em:** Luigi, 2026-12-16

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
    Então vejo "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor."

  Cenário: Hook bloqueia push sem gates
    Dado "PAG-42" em "implementing" na iteração 2
    Quando o agente tenta "git push" da branch da tarefa
    Então o hook bloqueia com "Push bloqueado: os quality gates da iteração 2 ainda não passaram."

  Cenário: Verificação de segurança sem instalar nada
    Dado que o gitleaks e o osv-scanner não estão instalados
    E que a branch não traz segredo nem dependência vulnerável nova
    Quando o security-auditor roda
    Então a verificação de segredos e a de dependências rodam mesmo assim e o gate passa

  Cenário: Segredo num commit da branch
    Dado que o gitleaks não está instalado
    E um commit da branch com um token do GitHub
    Quando o security-auditor roda
    Então o gate falha e o relatório aponta o arquivo e a linha, sem mostrar o segredo

  Cenário: Dependência vulnerável nova
    Dado que o osv-scanner não está instalado
    E que a branch acrescenta ao lockfile um pacote com vulnerabilidade alta
    Quando o security-auditor roda
    Então o gate falha com o pacote, a versão e o identificador da vulnerabilidade

  Cenário: Dependências que o Issue-Pilot não sabe ler
    Dado que o osv-scanner não está instalado
    E que a branch muda só o "pom.xml"
    Quando o security-auditor roda sem outros achados
    Então o gate passa e o relatório do checkpoint 2 diz "Dependências não verificadas: pom.xml. Confira-as com a ferramenta do projeto ou instale o osv-scanner: {link}"

  Cenário: Base de vulnerabilidades fora do ar
    Dado que a branch muda um lockfile e o osv.dev não responde
    Quando o security-auditor roda
    Então o gate termina com "error" e o relatório diz "Não foi possível consultar o osv.dev para verificar as dependências."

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
| Estado errado | A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor. |
| Push bloqueado | Push bloqueado: os quality gates da iteração {i} ainda não passaram. |
| Segredo (P10) | Segredo no commit {commit} ({tipo}). |
| Possível segredo (P10) | Possível segredo no commit {commit} ({tipo}): confira. |
| Dependências verificadas (P10) | Dependências verificadas: {arquivos}. |
| Dependências sem mudança (P10) | Nenhum arquivo de dependências conhecido mudou nesta branch. |
| Dependências não verificadas (P10) | Dependências não verificadas: {arquivos}. Confira-as com a ferramenta do projeto ou instale o osv-scanner: {link} |
| Base de vulnerabilidades fora (P10) | Não foi possível consultar o osv.dev para verificar as dependências. |
| Outro repositório (P7) | A spec v{n} de {key} foi escrita para o repositório {repositório}. Rode /issue-pilot:dev nele. |
| Escalada por erro (P3) | O gate {gate} não pôde rodar: {resumo}. A tarefa foi escalada para você. Resolva e rode /issue-pilot:dev --id {key}. |
| `approve` em `impl_review` (P5) | (texto retirado na feature 014, que implementa a aprovação do checkpoint 2) |
| Retomada (P4) | Retomando os quality gates (iteração {i} de {limite}). |
| Mudanças sem commit no início | Há mudanças sem commit neste repositório: {arquivos}. Faça o commit ou guarde-as e rode /issue-pilot:dev de novo. |
| Mudanças sem commit nos gates | Há mudanças sem commit: {arquivos}. Faça o commit antes dos quality gates. |
| Branch inválida | O nome de branch {branch} não serve: ele precisa ser válido no Git, conter {key} e não ser o branch padrão. |
| Delta pendente | Ainda há tarefas do plano a executar: {códigos}. |
| Tarefa revertida | {code} revertida ({commit}). |
| Tarefa em outro status | A tarefa {code} não pode ser marcada agora: ela está {status}. |
| Gate passou | {gate} passou. |
| Gate repetido | O {gate} já foi registrado nesta iteração. |
| Vulnerabilidade nova (P6) | {pacote} {versão}: {id} ({severidade}) |
| Vulnerabilidade antiga | Já existia no branch padrão: {pacote} {versão} ({id}). |
| Gates fechados | Os quality gates de {key} não estão abertos: a tarefa está em {estado}. |
| Outra branch aberta | Abra a branch {branch}, que é a da tarefa, e tente de novo. |
| Tarefas executadas (relatório) | {code} concluída ({commit}). {descrição} |
| Reversões (relatório) | {code} revertida ({commit}). {descrição} |
| Push sem resposta do servidor | Push bloqueado: não foi possível conferir os quality gates de {key}. Tente de novo. |
| Comentário no Jira, limite | Os quality gates falharam {limite} vezes e a tarefa foi escalada para {dev}. |
| Comentário no Jira, erro | O gate {gate} não pôde rodar e a tarefa foi escalada para {dev}. |
| Linha do relatório (comentário e status) | Iteração {i}, {gate}: {resultado}. {resumo} |

## Decisões registradas

- D8: limite padrão de 3 iterações (1–10 por tenant); bloqueantes: test-runner, code-reviewer (achado critical), security-auditor, acceptance-verifier.
- Q11: hook `PreToolUse` do plugin bloqueia `git push` da branch da tarefa e a abertura de PR enquanto os gates bloqueantes da iteração atual não passaram; commits locais são livres.
- `security-auditor`: segredos + dependências + revisão SAST pelo agente; Semgrep se estiver instalado. Até 2026-12-16, segredos e dependências exigiam o gitleaks e o osv-scanner na máquina do dev, e a falta deles era gate `error`; P10 (abaixo) troca isso.
- O backend confia nos resultados de gate (ADR-0002), mas grava o commit avaliado e só abre o PR se o head da branch for esse commit.
- Push da branch só na abertura do PR (feature 014).
- Deixado pronto pela 007 (2026-12-08): `record_gate_result` está registrada no MCP server como ferramenta de pipeline (exige `pipeline.execute` no projeto do repositório local) e responde "ainda não está disponível"; a implementação entra aqui. A pasta `plugin/hooks/` existe e está vazia. O limite de 600 requisições por minuto por token de CLI vale para as chamadas dos agentes.
- Deixado pronto pela 008 (2026-12-08): `ConfigHealthService.assertNoBlocking(tenantId, repositoryId, { pluginVersion })` (módulo `config-health`, exportado) recusa com 422 `CONFIG_INCOMPLETE` quando o repositório tem pendência bloqueante; o `/issue-pilot:dev` chama a mesma verificação que o `spec` (011). O perfil efetivo do repositório (comandos de teste, lint, typecheck e build) já entra na saúde; no plugin, a checagem local `project_profile.commands_executable` só procura o executável no PATH e **nunca roda** o comando (`apps/mcp-server/src/local-checks.ts`): executar os comandos é dos gates desta feature.
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. As transições de `quality_check` são do ator `system`: saem do resultado dos gates, no servidor. **A fechar aqui:** a rota genérica aceita `implementing → quality_check` do agente `implementer`; se o `record_gate_result` passar a fazer essa transição, ela sai da rota. O header `X-Issue-Pilot-Agent` é autodeclarado (revisão de 2026-12-10): hoje qualquer dev com token de CLI consegue mandar `implementer` e levar a tarefa a `quality_check`. Os gates continuam barrando a saída de `quality_check` (só o ator `system` sai dali), mas a decisão sobre essa transição precisa considerar isso. **Fechado nesta feature:** a transição continua na rota genérica, porque o `record_gate_result` não a faz; o servidor só a aceita com o plano executado, e só o resultado dos quatro gates tira a tarefa de `quality_check`. `gate_iteration` zera ao entrar em `implementing` vindo de `spec_approved`, `impl_review` ou `in_code_review`; em `escalated → implementing` ele não zerava na 009. **Superado nesta feature:** zera também ali e abre um ciclo novo, como no cenário "Retomar após escalada" (ADR-0017).
- Deixado pronto pela 010 (2026-12-10): as tarefas entram na pipeline pelo worker (`apps/worker/src/workflow/issue-intake.ts`, ADR-0013), em `ready` ou `needs_info`, com `issues.dor_result` e `dor_missing_fields`; a decisão é `planIntake` (`packages/domain/src/workflow/intake.ts`). `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status` e `POST /issues/{issueKey}/dor-validation` existem (`IssueQueryService`, módulo `workflow`), com as ferramentas `list_issues`, `get_issue` e `get_issue_status` (`apps/mcp-server/src/tools/issues.ts`) e os comandos `list`, `show` e `status`. A leitura não exige permissão: é limitada aos projetos em que o usuário tem papel. O próximo passo por estado é `issueNextStep` e a linha do status é `issueStatusLine`, em `packages/contracts/src/issues.ts`; **a preencher aqui:** `IssueStatus.pendingGates` e `lastGateRuns` (hoje sempre `[]`; no Zod são listas sem schema) e o relatório dos gates que o próximo passo de `escalated` cita. `gateIteration` e `gateIterationLimit` já saem no status. `IssueStatus.blockingHealthChecks` só informa; quem recusa com 422 é o `dev` desta feature.
- Deixado pronto pela 011 (2026-12-11): `GET /issues/{issueKey}/context?repositoryId=&pluginVersion=` (`SpecContextService`) já chama `ConfigHealthService.assertNoBlocking` (422) e devolve o perfil efetivo do repositório em `projectProfile`, a spec atual e `pendingDelta` (as tarefas do plano que não estão `done`, inclusive as `invalidated`; **mudou com a P1**: das `invalidated`, só as que esperam reversão); serve em qualquer estado da tarefa. A ferramenta `get_issue_context` (de pipeline) manda o repositório local e a versão do plugin. `specs`, `spec_versions` e `plan_tasks` existem (`specsRepo`); `plan_tasks.completed_at` e `completed_commit_sha` esperam a rota `PATCH /issues/{issueKey}/plan-tasks/{code}` desta feature (o `app_user` pode atualizar `plan_tasks`, mas não apagar). O `plan.json` gravado no repositório traz o plano resultante com o status de cada tarefa, escrito pelo servidor. `POST /issues/{issueKey}/approvals` só aceita `checkpoint: plan` (`approvalInputSchema`, no Zod; `SpecsService.approve`): o CP2 entra aqui, e a transição `impl_review → pr_draft` sai da rota genérica (`hasDedicatedRoute` em `state-machine.ts`). A ferramenta `approve_checkpoint` decide pelo estado e hoje só trata `spec_review`. Os arquivos `.issue-pilot/specs/<chave>/` são gravados pelo `save_spec` e ainda não entram em commit nenhum: a branch e os commits da tarefa são desta feature.
- Deixado pronto pela 012 (2026-12-14): o cenário "Feedback aceito no CP2 gera delta" tem o lado do servidor pronto. Em `impl_review`, `POST /issues/{issueKey}/feedback` aceito grava o feedback e o comentário **sem transicionar**; quem leva a tarefa a `implementing` é o `save_spec` com o `feedbackId` (ADR-0015), que grava a versão do delta na mesma transação e zera `gate_iteration`. `impl_review → implementing` saiu da rota genérica (`hasDedicatedRoute`). `specs.approved_version` não muda no CP2: a versão atual fica à frente da aprovada, e o `dev` desta feature segue a versão **atual** (`pendingDelta` do contexto traz as tarefas `pending` e `invalidated`). O contexto também traz `pendingFeedback` (feedbacks liberados e ainda sem versão): o `/issue-pilot:dev` não os aplica, mas pode avisar o dev. O enum `checkpoint` existe no banco (migração `0019_feedback`). `feedbacks.source = reviewer` e `checkpoint = pull_request` existem no schema, sem uso até a 014.
- 2026-12-16 — perguntas levantadas antes do plano, respondidas por Luigi (aprovadas as oito recomendações):
  - **P1 (tarefa invalidada):** a tarefa continua `invalidated` e ganha o registro da reversão (data e commit). Só entra no delta a invalidada que chegou a ser concluída e ainda não foi revertida. "Refazer" é sempre a tarefa nova que a substitui (no cenário, T-4).
  - **P2 (quando decidir):** os quatro gates sempre rodam, e o servidor decide quando os quatro resultados da iteração estão registrados, como diz o contrato. O cenário "Gate falha e é corrigido" vale com os quatro registrados.
  - **P3 (gate em `error`):** com qualquer `error`, a tarefa vai direto a `escalated`, com texto próprio (não o de "falharam {limite} vezes"). O dev resolve e roda `/issue-pilot:dev` de novo.
  - **P4 (sessão interrompida nos gates):** em `quality_check`, o `/issue-pilot:dev` não transiciona e roda só os gates sem resultado na iteração atual. O texto de "Estado errado" não muda.
  - **P5 (`approve` do CP2):** fica inteiro na 014, junto com a abertura do PR (a nota da 011 acima fica superada neste ponto). Aqui, `impl_review → pr_draft` só sai da rota genérica, e o `approve` em `impl_review` responde que ainda não está disponível.
  - **P6 (o que reprova o `security-auditor`):** segredo nos commits da branch, vulnerabilidade alta ou crítica que a branch introduziu, ou achado SAST `critical`. O que já existia no branch padrão vai só para o relatório.
  - **P7 (outro repositório do projeto):** o `dev` recusa com "A spec v{n} de {key} foi escrita para o repositório {repositório}. Rode /issue-pilot:dev nele."
  - **P8 (evidência):** só a referência (nome do teste ou `arquivo:linha`), sem trecho de código; o mesmo vale para os achados dos outros gates.
- 2026-12-16 — plano aprovado por Luigi, com a ADR-0017, os 17 textos de apoio (tabela acima, a partir de "Outro repositório (P7)") e as decisões de margem:
  - resultado de gate de outro commit deixa de contar, e os quatro gates rodam de novo sem gastar iteração;
  - `error` prevalece sobre `failed` e escala na hora;
  - lint, typecheck ou build quebrado reprova o `test-runner`, não só o teste;
  - vulnerabilidade introduzida sem severidade informada conta como alta;
  - sem resposta do servidor, o hook bloqueia o push da branch de tarefa do Issue-Pilot;
  - a branch sai do branch padrão como está na máquina, sem `git fetch`.
- 2026-12-16 — **O que mudou na execução:**
  - `start_quality_gates` não lê o contexto da tarefa, que a relê no Jira: com o Jira fora do ar, quem já implementou continua podendo rodar os gates.
  - A varredura de dependências compara com o branch padrão sempre que há algum achado, não só com achado alto: sem isso, uma vulnerabilidade média antiga sairia como nova.
  - O gitleaks sai com código 0 e relatório vazio quando o intervalo de commits é inválido. A ferramenta trata a linha de erro do log como `error`.
  - P7 não barra quando o repositório da spec não existe mais (desvinculado e vinculado de novo ganha outro id).
  - Textos de apoio confirmados por Luigi em 2026-12-17 (escritos pelo agente, fora da tabela): branch da tarefa ou branch padrão ausentes nesta cópia; commit fora da branch; scanner que não terminou; "A tarefa {key} já tem a branch {branch}."; "O resultado não é da iteração atual dos quality gates (iteração {i})."; e os cinco motivos de recusa de um resultado contraditório, que só o agente do gate lê.
- 2026-12-17 — **O que mudou na execução de P10:**
  - Credencial sem aspas num arquivo `.env` (menos os de exemplo) também aparece como "Possível segredo". O plano só previa valor entre aspas, e arquivo `.env` não usa.
  - `package.json` com dependência nova e lockfile que não mudou junto entra em "Dependências não verificadas": o lockfile antigo não diz a versão dela.
  - `go.mod` de antes do Go 1.17 é lido, mas sai como não verificado: ele não lista as dependências indiretas.
  - A severidade pode diferir da do osv-scanner: a verificação própria usa a classificação do osv.dev, e o osv-scanner, o CVSS. Numa comparação em doze lockfiles, as vulnerabilidades achadas foram as mesmas; seis saíram como altas só pelo osv-scanner (cinco sem CVSS e uma `MODERATE` com CVSS 7,8).
  - Textos de apoio novos, confirmados por Luigi em 2026-12-17: "A verificação de segurança deste commit deu {resultado}: registre o gate com esse resultado." (só o agente lê) e, na saída da ferramenta, "Segredos: {gitleaks ou verificação própria}" e "Dependências: {osv-scanner ou verificação própria}".
- 2026-12-17 — **O que mudou com a revisão independente** (correções pedidas por Luigi; nenhum texto novo):
  - O hook confere a branch atual quando o nome vem de uma expressão do shell (`"$(git rev-parse --abbrev-ref HEAD)"`, `$BRANCH`) ou de `@`; acha a chave depois de sublinhado (`feat_PAG-42`); e reconhece `timeout`, `env -i` e semelhantes, `if`/`do`, `gh -R … pr create`, comando continuado na linha de baixo e `refs/heads/*`. Também barra a abertura de PR e a gravação na branch pelas ferramentas de um MCP server do GitHub. Redirecionamento (`2>&1`, `> arquivo`) não conta como nome de branch, e no `gh api` a branch é a do campo `head` (o `-H` ali é um cabeçalho HTTP).
  - Sem resposta do servidor, o hook procura a spec também no commit da branch, não só na pasta aberta. As consultas de várias branches saem ao mesmo tempo, para caber no prazo de 15 s.
  - O `record_gate_result` do `security-auditor` roda a verificação se ela não rodou para o commit, e só aceita o resultado dela quando ela deu `failed` ou `error`: com o osv.dev fora do ar, `failed` é recusado e a tarefa escala (P3).
  - A verificação própria de segredos lê também os commits de merge: conta a linha que nenhum dos lados tinha.
  - O servidor recusa (400) a branch igual ao branch padrão e o resultado com `finishedAt` antes de `startedAt`.
- 2026-12-17 — **O que mudou com a terceira revisão independente** (correções pedidas por Luigi). Os textos novos estão na tabela, confirmados por Luigi em 2026-12-17: "Vulnerabilidade nova (P6)" (já saía assim, sem estar na tabela), "Gates fechados", "Outra branch aberta", "Tarefas executadas" e "Reversões".
  - O relatório do checkpoint 2 no `/issue-pilot:status` traz as tarefas executadas e as revertidas, com o commit de cada uma.
  - Com o osv.dev fora do ar, o resumo do gate leva o texto da tabela mesmo que o agente escreva outra coisa. Um identificador que a consulta em lote devolve e o detalhe não tem (404) conta como vulnerabilidade sem classificação, ou seja, alta: antes, o gate terminava em `error`.
  - O hook reconhece `bash -ec` e semelhantes, aspas com escape, `eval`, `Invoke-Expression`, `refs` com `~0` ou `heads/`, `gh api graphql` com `createPullRequest`, e não toma `<<<` nem `<<` entre aspas por heredoc. Deixa passar o que não publica a branch: `--tags` sozinho e a remoção de branch. Os prazos somados cabem nos 15 s.
  - `complete_plan_task` exige a branch da tarefa aberta. O servidor recusa (400) nome de branch inválido no Git.
  - O comentário da escalada só cita os resultados que contaram: os de um commit anterior da mesma iteração ficam de fora.
  - Textos que só o agente lê, fora da tabela: em `start_implementation`, "Os quality gates de {key} já estão abertos na branch…", "Branch", "Iteração em curso", "Nenhuma tarefa do plano a executar…", "A spec completa está em…" e o pedido de `branchName` com a convenção em texto livre; em `start_quality_gates`, "Commit avaliado", "Base da comparação" e "Gates a rodar"; em `run_security_scan`, "Resultado das ferramentas", "Semgrep: instalado/não instalado" e "Nenhum achado das ferramentas."; em `record_gate_result`, "Estado: {estado}"; e "mais {n}" no fim de uma lista longa de arquivos.
- 2026-12-16 — **Limites conhecidos:**
  - O servidor não confere se o resultado de um gate é verdadeiro (ADR-0002, ADR-0017).
  - O hook não pega alias, script, terminal fora do Claude Code nem um push dentro de uma substituição entre aspas (`saida="$(git push)"`) ou entregue a um shell pela entrada padrão (`bash <<EOF`), e o Claude Code segue em frente se ele quebrar ou estourar o prazo de 15 s.
  - Vale o commit do resultado mais recente (ADR-0017): um resultado de commit antigo que chegue atrasado pode fechar a iteração com ele. O servidor não vê o `HEAD`; o MCP server só manda o atual, e a 014 confere o commit antes de abrir o PR.
  - `implementing` não tem prazo, como já era: uma tarefa abandonada fica nesse estado até alguém rodar o `dev`.
  - A branch só existe na máquina do dev até a 014: em outra cópia do repositório, o `dev` para e pede a branch.
  - (P10) A verificação própria reconhece menos formatos de segredo que o gitleaks; o que ela não reconhece depende da leitura do `security-auditor`, que é um modelo.
  - (P10) Um arquivo de dependências fora da lista de nomes conhecidos não gera aviso próprio; por isso o relatório sempre diz quais arquivos foram verificados.

- 2026-12-17 — **P9 (texto do 409 para `→ implementing`), decidida por Luigi:** vale o texto desta feature, "A implementação só pode rodar nos estados spec_approved, implementing ou escalated.", também na rota de transições. Os exemplos `ready → implementing` e `done → implementing` de RF-014 (spec 009) passam a esperá-lo.
- 2026-12-17 — **P10 (segurança sem instalar nada), decidida por Luigi:** o dev não precisa instalar o gitleaks nem o osv-scanner. O plugin procura segredos nos commits da branch e consulta a API pública do osv.dev para as dependências. Java fica fora.
  - **Dependências lidas pelo plugin:**

    | Linguagem | Arquivo |
    |---|---|
    | JavaScript e TypeScript | `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock` |
    | Python | `poetry.lock`, `uv.lock`, `requirements*.txt` com todas as versões fixadas (`==`) |
    | Go | `go.mod` |
    | Rust | `Cargo.lock` |
    | Ruby | `Gemfile.lock` |
    | PHP | `composer.lock` |
    | .NET | `packages.lock.json` |

  - **Arquivo de dependências que o plugin não sabe ler:** o gate não reprova por isso; o aviso "Dependências não verificadas" entra como achado `minor` e aparece no relatório do checkpoint 2. Vale para Java (`pom.xml`, `build.gradle`), para `requirements.txt` sem versões fixadas, para manifesto alterado sem lockfile no repositório e para lockfile em formato inesperado.
  - **Com o gitleaks ou o osv-scanner instalados,** o plugin usa cada um no lugar da verificação própria, porque cobrem mais. Se o instalado falhar, vale a verificação própria.
  - **O que sai da máquina do dev:** para o osv.dev, nomes e versões dos pacotes, inclusive os de nome interno, como já era com o osv-scanner. Nunca o código.
- 2026-12-17 — Escolhas de margem de P10, aprovadas por Luigi com este texto:
  1. Dependências só são verificadas quando a branch muda um arquivo de dependências. Sem mudança, nada é consultado, e as vulnerabilidades antigas não entram no relatório. (Com o osv-scanner, até aqui, a varredura era sempre completa.)
  2. Segredo de formato reconhecível (chave privada, AWS, GitHub, GitLab, Slack, Google, Stripe, npm, Anthropic, OpenAI) é `critical` e reprova. Padrão genérico (`senha = "..."`, senha em URL, JWT) é `major`: vai para o relatório como "Possível segredo", e o `security-auditor` confere no código e reprova se for real. Reprovar direto barraria exemplos e dados de teste.
  3. O comentário `gitleaks:allow` na linha vale também para a verificação própria. O `security-auditor` já confere se a branch criou exceções.
  4. Reprova a vulnerabilidade classificada como `HIGH` ou `CRITICAL` no osv.dev. Sem classificação em nenhum dos registros equivalentes, continua contando como alta, menos o aviso de pacote sem manutenção, que é `info`.
  5. Se o osv.dev não responde depois de três tentativas, o gate termina em `error` e a tarefa escala (P3): passar sem verificar esconderia o problema.
- 2026-12-19 — **Texto de "Estado errado" ampliado, aprovado por Luigi:** desde a mudança da 014 (o dev volta de `in_code_review` a `implementing` quando o revisor pede mudanças), o texto passa a ser "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor.", aqui e nos exemplos de RF-014 (spec 009).

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As dez levantadas (P1 a P10) estão em "Decisões registradas".
