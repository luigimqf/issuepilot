# Tarefas — Feature 013

> Gerado pelo agente a partir de `plan.md` (aprovado por Luigi em 2026-12-16).
> Em toda tarefa de código, o teste citado em "Antes" é escrito primeiro e precisa falhar pelo motivo esperado; o que falhou e o que passou vai para o Registro.
> `[P]` marca tarefas que podem rodar em paralelo com as vizinhas também marcadas.
> Nesta feature não há tela: a "interface" é o MCP server (Fase C) e o plugin (Fase D).

## Fase A — Contratos e testes de aceite que falham

- [x] T01 `spec.md`: os 17 textos de apoio aprovados com o plano entram na tabela "Textos da interface"; as seis decisões de margem entram em "Decisões registradas". — **verificação:** tabela da spec igual à do plano, conferida no diff
- [x] T02 [P] ADR-0017 "Gates na máquina do dev, decisão no servidor" em `specs/adr/0017-gates-na-maquina-do-dev.md`, a partir do template. — **verificação:** `./scripts/check-placeholders.sh specs/adr` sem pendência na ADR nova
- [x] T03 [P] `specs/glossario.md` (Iteração, Ciclo de gates, `quality_check → escalated` por `error`, reversão de `PlanTask`) e `specs/product.md` (RF-021: cenário do delta; RF-022: P6 e P8). — **verificação:** diff revisado contra a seção do plano
- [x] T04 `contracts/openapi.yaml`: plano e transição (itens 1 a 3, 9 e 10 do plano). — **verificação:** `pnpm contract:check`
- [x] T05 `contracts/openapi.yaml`: gates e status (itens 4 a 8). — **verificação:** `pnpm contract:check`
- [x] T06 [P] `contracts/modelo-de-dados.md`: os seis itens do plano. — **verificação:** colunas, único e eventos iguais aos do plano, conferidos no diff
- [x] T07 `packages/contracts`: `gates.ts` (schemas e `currentGateIteration`), `planTaskSchema`, `planTaskChangeSchema`, transição com `repositoryId`/`branchName`, `pendingGates` e `lastGateRuns` tipados, `branchName` no status. Antes: `gates-parity.test.ts` e casos novos em `specs-parity` e `issues-parity`. — **verificação:** `pnpm --filter @issue-pilot/contracts test parity`
- [x] T08 `GATE_MESSAGES` e as funções de texto (falha, relatório, comentário de escalada, "AC-n sem evidência"). Antes: `gates-spec-texts.test.ts`, que lê a tabela da spec 013. — **verificação:** `pnpm --filter @issue-pilot/contracts test gates-spec-texts`
- [x] T09 Suporte do aceite: `CliSession` com `git(...)`, commits de fixture e execução do `hook.js`; `World.seedSpec` com repositório e plano escolhidos; `implementacao.shared.ts` com os agentes simulados. — **verificação:** typecheck dos testes; os cenários antigos que usam `seedSpec` continuam passando
- [x] T10 `RF-021-implementacao.feature`: primeira implementação, só o delta, retomar após escalada, estado errado, feedback do CP2, outro repositório (P7). — **verificação:** os 6 cenários falham por ferramenta ou rota ausente
- [x] T11 `RF-022-quality-gates.feature`: gates passam, falha e correção, achado não crítico, achado crítico, AC sem evidência, limite estourado, ferramenta ausente, hook, sessão interrompida (P4), `approve` indisponível (P5). — **verificação:** os 10 cenários falham por ferramenta, rota ou hook ausente
- [x] T12 [P] RF-012: a parte do `dev` em "Pendência bloqueante impede spec e dev". — **verificação:** o cenário falha só no passo do `dev`

## Fase B — Backend

**Domínio**

- [x] T13 Máquina de estados: zeragem a partir de `escalated`, abertura da iteração em `→ quality_check`, `impl_review → pr_draft` com rota própria, texto do estado errado; o par de exemplo dos três testes antigos muda. Antes: casos em `state-machine.test.ts` e `spec-approval.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/domain test state-machine spec-approval`
- [x] T14 [P] `specs/plan-progress.ts`: `pendingDelta` e `decidePlanTaskChange` (concluir, reverter, repetir). Antes: `plan-progress.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/domain test plan-progress`
- [x] T15 [P] `gates/decision.ts`: `validateGateRun`, `gateRunsOfRound`, `pendingGates`, `decideGateRound`. Antes: `gate-decision.test.ts` com cada linha da tabela do plano, commits misturados, limite 1 e limite reduzido. — **verificação:** `pnpm --filter @issue-pilot/domain test gate-decision`
- [x] T16 Tipos de evento novos e paridade domínio × contracts de `GATE_AGENTS`, `GATE_RESULTS` e textos. Antes: casos em `catalog-parity.test.ts` da API. — **verificação:** `pnpm --filter @issue-pilot/api test catalog-parity`

**Banco**

- [x] T17 Schema e migração `0021_gates` (`pnpm db:generate`, parte manual no fim) e o `down`. Antes: em `database.test.ts`, aplica, reverte e aplica; em `isolation.test.ts`, `gate_runs` em `BUSINESS_TABLES`; somente inserção (REVOKE e trigger), único e check da reversão. — **verificação:** `pnpm --filter @issue-pilot/db test database isolation` e `pnpm db:migrate` local
- [x] T18 `gateRunsRepo` (inserir, listar por ciclo e iteração; gate repetido devolve `null`). Antes: `gate-runs-repo.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/db test gate-runs-repo`
- [x] T19 [P] `specsRepo.completePlanTask` e `revertPlanTask`, condicionais ao status. Antes: casos em `specs-repo.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/db test specs-repo`
- [x] T20 [P] `issuesRepo.applyTransition` com iteração, ciclo e `branchName`. Antes: casos em `issues-repo.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/db test issues-repo`

**API**

- [x] T21 `PATCH /issues/{key}/plan-tasks/{code}` (`PlanTasksService`), com os eventos. Antes: `plan-tasks.test.ts` (200, repetição, 400, 403, 404, 409 de estado e de status, agente em nome do dev). — **verificação:** `pnpm --filter @issue-pilot/api test plan-tasks`
- [x] T22 `pendingDelta` do domínio no contexto; `PlanTask` com a reversão. Antes: casos em `specs.test.ts` (a invalidada nunca concluída sai; a concluída e não revertida fica). — **verificação:** `pnpm --filter @issue-pilot/api test specs.test`
- [x] T23 Ida a `implementing` na rota de transições: repositório da spec (P7), saúde (422), branch, ciclo. Antes: casos em `workflow.test.ts`; os helpers antigos passam a mandar repositório e branch. — **verificação:** `pnpm --filter @issue-pilot/api test workflow.test`
- [x] T24 Ida a `quality_check` com delta vazio, iteração aberta e `impl_review → pr_draft` recusada. Antes: casos em `workflow.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/api test workflow.test feedback`
- [x] T25 `POST /gate-runs`: conferências, redação de segredos, gravação e `gate.recorded`, ainda sem decidir. Antes: `gate-runs.test.ts` (400 de cada contradição, 403, 404, 409 de estado, versão, iteração e repetição). — **verificação:** `pnpm --filter @issue-pilot/api test gate-runs`
- [x] T26 Decisão com o quarto resultado: `impl_review`, `implementing`, `escalated`; corrida entre dois quartos resultados; sincronização depois do commit. Antes: casos em `gate-runs.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/api test gate-runs`
- [x] T27 Comentário de escalada pela `CommentOutbox` (`reason: escalated`): limite e `error`; fila fora → 503 e nada gravado. Antes: casos em `gate-runs.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/api test gate-runs`
- [x] T28 `GET /gate-runs` e `GET /status` (`pendingGates`, `lastGateRuns`, `branchName`). Antes: casos em `gate-runs.test.ts` e `issues.test.ts` (ciclo atual, acesso por projeto). — **verificação:** `pnpm --filter @issue-pilot/api test gate-runs issues.test`

## Fase C — MCP server

- [x] T29 `git-workspace.ts`: branch atual e padrão, base, mudanças sem commit, criar e retomar branch, validar nome, conferir commit. Antes: `git-workspace.test.ts` com Git real em pasta temporária. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test git-workspace`
- [x] T30 `start_implementation`. Antes: `implementation.test.ts` (estado errado, P7, spec local diferente ou ausente, mudança sem commit, branch nova e retomada, transição recusada, textos). — **verificação:** `pnpm --filter @issue-pilot/mcp-server test implementation`
- [x] T31 `complete_plan_task`. Antes: casos em `implementation.test.ts` (concluir, reverter, commit inexistente, contexto descartado). — **verificação:** `pnpm --filter @issue-pilot/mcp-server test implementation`
- [x] T32 `start_quality_gates`, com a retomada (P4) e a troca de commit. Antes: `gates.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test gates`
- [x] T33 `record_gate_result`, que sai de `tools/pending.ts`: commit, iteração e versão preenchidos pela ferramenta; árvore suja recusada; resposta perdida conferida no servidor; texto de cada decisão. Antes: casos em `gates.test.ts`; os testes que a usavam como ferramenta pendente passam a `open_pull_request`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test gates server.test`
- [x] T34 Saídas reais do gitleaks e do osv-scanner gravadas como fixture (com e sem achado, sem pacotes, erro), sem dado sensível. **Se a severidade não vier no JSON do osv-scanner, parar e perguntar.** — **verificação:** fixtures em `apps/mcp-server/tests/fixtures/` com a versão de cada ferramenta anotada no Registro
- [x] T35 `security-scan.ts`: leitura das saídas e classificação por P6 (introduzida × já existente; sem severidade = alta). Antes: `security-scan.test.ts` sobre as fixtures. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test security-scan`
- [x] T36 `run_security_scan`: execução com prazo, worktree temporária da base sempre removida, ferramenta ausente. Antes: casos em `security-scan.test.ts` com executor simulado. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test security-scan`
- [x] T37 [P] `get_issue_status` com o relatório do ciclo em bloco de dado; `approve_checkpoint` em `impl_review` com o texto de P5. Antes: casos em `server.test.ts` e `specs.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test server.test specs.test`
- [x] T38 Hook, detecção: `git push` e abertura de PR na linha de comando. Antes: `hook.test.ts` (`git -C x push`, `cd a && git push`, refspec, PowerShell, `git stash push` e texto entre aspas, que não são push). — **verificação:** `pnpm --filter @issue-pilot/mcp-server test hook`
- [x] T39 Hook, decisão: tarefa pela branch, consulta ao status, liberação por estado, sem resposta do servidor. Antes: casos em `hook.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test hook`
- [x] T40 `bundle.ts` gera `main.js` e `hook.js`. Antes: em `plugin.test.ts`, os dois arquivos sobem fora do monorepo e o servidor lista 24 ferramentas. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test plugin`

## Fase D — Plugin

- [x] T41 `commands/dev.md`. Antes: em `plugin.test.ts`, ferramentas permitidas, ordem dos gates, paralelo só entre `code-reviewer` e `security-auditor`, parada por estado do servidor. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test plugin`
- [x] T42 [P] `agents/implementer.md` e `skills/implementar/SKILL.md`. Antes: em `plugin.test.ts`, um commit por tarefa, sem push, `done` intocada, conteúdo é dado. — **verificação:** idem
- [x] T43 [P] `agents/{test-runner,code-reviewer,security-auditor,acceptance-verifier}.md` e `skills/revisar/SKILL.md`. Antes: em `plugin.test.ts`, nenhum tem ferramenta de edição, cada um registra só o próprio gate, evidência sem código (P8). — **verificação:** idem
- [x] T44 `hooks/hooks.json`. Antes: em `plugin.test.ts`, evento, matcher, forma sem shell, prazo e caminho do pacote. — **verificação:** idem, e `claude plugin validate ./plugin`
- [x] T45 Versão 0.7.0 (`version.ts`, `package.json`, `plugin.json`), `plugin/README.md` (ferramentas novas, gitleaks e osv-scanner como requisito, o que o osv-scanner envia ao osv.dev), `status.md` e `approve.md`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test plugin`

## Fase E — Fechamento

- [x] T46 (depois da Fase F) Aceite completo: `RF-021`, `RF-022` e o cenário de RF-012 passando, sem regressão nos demais. — **verificação:** `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`
- [x] T47 `pnpm lint && pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm contract:check`. — **verificação:** saídas no Registro
- [x] T48 [P] Documentos: status da spec e "O que mudou na execução"; `specs/features/README.md`; nota "Deixado pronto pela 013" na 014 e na 015; armadilhas novas no `AGENTS.md`, com a correção da que diz que um subagente não inicia outro. — **verificação:** diff revisado
- [x] T49 (depois da Fase F) Skill `verificacao`. — **verificação:** resultado de cada item no Registro
- [x] T50 `roteiro-manual.md` (fora do Git), passo a passo: instalar os scanners, rodar o `dev` de verdade num repositório de teste, provocar uma falha, ver o hook barrar um push no Windows, escalar e retomar. — **verificação:** `git status` não lista o arquivo
- [x] T51 **(Luigi)** Rodar o roteiro manual. — **verificação:** resultado de cada passo no Registro (achado de 2026-12-17: Fase G)

## Fase F — Segurança sem instalar nada (P10)

> Acrescentada em 2026-12-17, depois da aprovação da spec e do plano revisados. A T46 e a T49 só fecham no fim desta fase. Testes do MCP server: `pnpm --filter @issue-pilot/mcp-server test <arquivo>`.

- [x] T52 Documentos: `specs/product.md` (RF-022) e ADR-0017 (verificação própria, scanners opcionais, osv.dev chamado pelo plugin). — **verificação:** diff revisado contra a seção P10 do plano
- [x] T53 Aceite que falha: em `RF-022-quality-gates.feature`, os cinco cenários de segurança no lugar de "Ferramenta de segurança ausente"; servidor HTTP local que simula o osv.dev; `OSV_API_URL` só com `NODE_ENV=test`. — **verificação:** os cenários falham por falta da verificação própria, não por passo ausente
- [x] T54 `GATE_MESSAGES`: entram os seis textos de P10 e sai `toolMissing`. Antes: `gates-spec-texts.test.ts` contra a tabela da spec (hoje vermelho em "Ferramenta ausente"). — **verificação:** `pnpm --filter @issue-pilot/contracts test gates-spec-texts`
- [x] T55 [P] `GitWorkspace`: linhas acrescentadas por commit, arquivos mudados e conteúdo de um arquivo num commit. Antes: casos em `git-workspace.test.ts` com Git real (segredo posto e tirado no commit seguinte, arquivo renomeado, binário, nome com espaço e acento). — **verificação:** `git-workspace`
- [x] T56 [P] `security/secrets.ts`. Antes: `secrets.test.ts`, com um caso que acusa e um que não acusa por formato, genérico como `major`, marcador ignorado, `gitleaks:allow`, valor nunca devolvido, e todo formato inequívoco de `redactSecrets` reconhecido. Os segredos dos testes são montados na hora, nunca escritos no arquivo. — **verificação:** `secrets`
- [x] T57 [P] `security/lockfiles.ts`, JavaScript: `package-lock.json` (v1 a v3), `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock` (clássico e atual). Antes: `lockfiles.test.ts` sobre arquivos gerados pela ferramenta real, com pacote de escopo, apelido, dependência local e de Git. — **verificação:** `lockfiles`
- [x] T58 [P] `security/lockfiles.ts`, Python, Go, Rust, Ruby, PHP e .NET; e o que é "não verificado" (Java, `requirements.txt` sem versão fixada, manifesto sem lockfile, formato inesperado). Antes: casos em `lockfiles.test.ts`; ferramenta que não estiver nesta máquina usa lockfile de projeto público, com a origem no Registro. — **verificação:** `lockfiles`
- [x] T59 `security/osv.ts`: lote de até 1.000, paginação, detalhe por identificador, apelidos, retirado, sem classificação, aviso do RustSec, prazo e três tentativas. Antes: `osv.test.ts` sobre respostas reais gravadas e `fetch` simulado. — **verificação:** `osv`
- [x] T60 `runSecurityScan`: scanner instalado ou verificação própria; scanner que falha cai na própria; nada mudou = nenhuma consulta; a resposta diz o que foi usado e quais arquivos foram verificados. Antes: casos em `security-scan.test.ts`; os de ferramenta ausente mudam de resultado por decisão de P10. — **verificação:** `security-scan`
- [x] T61 `record_gate_result` do `security-auditor`: acrescenta os achados da varredura do mesmo commit que faltarem e recusa `passed` quando ela deu `failed` ou `error`. Antes: casos em `gates.test.ts`. — **verificação:** `gates`
- [x] T62 Plugin: `security-auditor.md` ("Possível segredo" conferido no código; exceções), descrição da ferramenta, `plugin/README.md` (scanners opcionais; o que vai ao osv.dev). Antes: casos em `plugin.test.ts`. — **verificação:** `plugin`, `claude plugin validate ./plugin`
- [x] T63 Conferência real nesta máquina, sem os scanners no PATH e com o osv.dev de verdade: segredo novo, pacote vulnerável novo, só antigos, `pom.xml`, sem rede; e a comparação com o que o gitleaks e o osv-scanner acham no mesmo repositório. — **verificação:** resultados no Registro
- [x] T64 [P] `AGENTS.md` (armadilha dos scanners), "O que mudou na execução" da spec e `roteiro-manual.md` sem o passo de instalação. — **verificação:** diff revisado
- [x] T65 Repetir a T47 inteira, inclusive o pacote do plugin. — **verificação:** saídas no Registro; em seguida, T46 e T49

## Fase G — Mudança de escopo recusada volta ao checkpoint (achado do roteiro manual, 2026-12-17)

Decidido pelo Luigi em 2026-12-17: a mudança de escopo recusada devolve a tarefa ao checkpoint de onde veio o feedback (`scope_changes.return_state`: `spec_review` ou `impl_review`), sem nova versão nem gates repetidos. A aprovação continua indo para `ready`. A condição da DoR (P8 da 012) vale para as duas.

- [x] T66 Documentos: `specs/product.md` (RF-020), glossário (duas transições novas), spec e plano da 012, `contracts/modelo-de-dados.md` e as descrições de `decideScopeChange` e `transitionIssue` no `openapi.yaml`. — **verificação:** diff revisado; `pnpm contract:check`
- [x] T67 Aceite que falha: em `RF-020-mudanca-de-escopo.feature`, a recusa volta a `spec_review`, e um cenário novo para a recusa no checkpoint 2 volta a `impl_review`. — **verificação:** os dois cenários falham pelo estado (`ready`), não por passo ausente
- [x] T68 Domínio: `needs_info → spec_review` e `needs_info → impl_review` (ator `scope_approver`), e `decideScopeChange` devolve o destino. Antes: casos em `state-machine.test.ts` e `feedback-decision.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/domain test`
- [x] T69 Contratos: o aviso "Mudança de escopo recusada por {nome}" também aparece com a tarefa de volta ao checkpoint. Antes: casos no teste de `feedbackStatusNotices`. — **verificação:** `pnpm --filter @issue-pilot/contracts test`
- [x] T70 API: `ScopeChangesService.decide` leva a tarefa ao destino decidido e pede a sincronização. Antes: casos em `scope-changes.test.ts` para os dois checkpoints. — **verificação:** `scope-changes`
- [x] T71 `AGENTS.md` (transições e armadilha da mudança de escopo); `pnpm lint`, `typecheck`, `test` e o aceite completo. — **verificação:** saídas no Registro
- [x] T72 **(com aprovação do Luigi)** KAN-16 do tenant `minha-empresa`, presa em `spec_generating`, levada de volta a `impl_review`. — **verificação:** estado e evento no Registro

## Fase H — Correções da revisão independente (2026-12-17)

Pedidas pelo Luigi depois do relatório do revisor. Nenhum texto de interface novo.

- [x] T73 Hook: expressão do shell, `@`, chave depois de `_`, programas e palavras do shell na frente, `gh -R`, continuação de linha, ferramentas MCP do GitHub, spec no commit da branch e consultas ao mesmo tempo. Antes: casos em `hook.test.ts` e `plugin.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test`
- [x] T74 `record_gate_result` do `security-auditor`: roda a verificação que faltar e só aceita o resultado dela quando não passou. Antes: casos em `security-scan.test.ts`. — **verificação:** a mesma
- [x] T75 Segredos em commit de merge. Antes: caso em `git-workspace.test.ts` com conflito de verdade. — **verificação:** a mesma
- [x] T76 API e contrato: branch igual ao padrão e `finishedAt` antes de `startedAt` → 400. Antes: casos em `implementation-transitions.test.ts` e `gate-runs.test.ts`. — **verificação:** `pnpm contract:check` e `pnpm test`
- [x] T77 Spec (nota da 009 superada, limites), plano e `AGENTS.md`. — **verificação:** lint, typecheck, testes e aceite no Registro
- [x] T78 Hook (segunda revisão independente): redirecionamento lido como nome de branch (`git push origin 2>&1` passava) e `-H` do `gh api` lido como `--head`. Antes: casos em `hook.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test hook`

## Fase I — Correções da terceira revisão independente (2026-12-17)

Pedidas pelo Luigi ("corrigir tudo"). Textos novos na tabela da spec, confirmados por ele no mesmo dia.

- [x] T79 Spec, plano e contrato: textos, limites, nota da 009 fechada e notas da 011 atualizadas. — **verificação:** `pnpm contract:check` e `gates-spec-texts.test.ts`
- [x] T80 Relatório do checkpoint 2 com as tarefas executadas. Antes: casos em `gates.test.ts` e no aceite. — **verificação:** `pnpm test` e RF-022
- [x] T81 Segurança: texto do osv.dev fora do ar posto pela ferramenta, 404 no detalhe e vulnerabilidade nova pela tabela. Antes: casos em `security-scan.test.ts` e `osv.test.ts`. — **verificação:** a mesma
- [x] T82 Hook: formas que escapavam, o que não publica e prazos. Antes: casos em `hook.test.ts`. — **verificação:** `pnpm --filter @issue-pilot/mcp-server test`
- [x] T83 `complete_plan_task` confere a branch; API recusa nome inválido no Git, responde "gates fechados" e tira do comentário o resultado que não contou. Antes: casos em `implementation.test.ts`, `implementation-transitions.test.ts`, `gate-runs.test.ts` e `gate-decision.test.ts`. — **verificação:** `pnpm test`
- [x] T84 Aceite: "Retomar após escalada" confere a sequência de estados e "Achado crítico" confere a correção. — **verificação:** `pnpm test:e2e`
- [x] T85 `AGENTS.md`, lint, typecheck, testes e aceite completos. — **verificação:** saídas no Registro

## Ordem e paralelismo

- Fase G: T66 antes de tudo; T67 a T70 com o teste antes do código; T72 só depois da T71.

- Fase F: T52 a T54 primeiro. T55 a T58 não dependem umas das outras (T57 e T58 mexem no mesmo arquivo: em sequência). T59 antes de T60, e T60 antes de T61.

- A Fase A vem inteira antes do código: T04 e T05 mexem no mesmo arquivo, e T07 e T08 dependem deles.
- Na Fase B, o domínio vem antes do banco, e o banco antes da API. T25, T26 e T27 são em sequência, no mesmo service.
- T34 vem antes de T35 e pode parar a feature para uma pergunta: convém adiantá-la, já que não depende de nada.
- T09 a T12 ficam vermelhos até a Fase D; os cenários vão passando à medida que cada ferramenta entra.

## Registro

- 2026-12-16 — Branch `feat/013-implementacao-gates` avançada por fast-forward até a main (`63feeea`, com a 016 pelo PR #16).
- 2026-12-16 — Spec aprovada por Luigi. A leitura levantou oito perguntas (P1 a P8), respondidas no mesmo dia com as recomendações; estão em "Decisões registradas" da spec.
- 2026-12-16 — Plano aprovado por Luigi ("aprovado"), com as seis decisões de margem, os 17 textos de apoio e a ADR-0017.
- 2026-12-16 — Tarefas aprovadas por Luigi ("aprovado, instalado"), com a T34 adiantada para logo depois da Fase A. gitleaks e osv-scanner instalados por ele com o winget.
- 2026-12-16 — T01 a T06: spec com os 17 textos e as seis decisões; ADR-0017; glossário e PRD; OpenAPI e modelo de dados. `pnpm contract:check` → "Contrato válido".
- 2026-12-16 — T07 e T08: antes, 23 testes falhando (schemas e textos ausentes); depois, `@issue-pilot/contracts` com 337 passando. A "Linha do relatório" sai com o resumo como foi escrito, sem ponto acrescentado, como está na tabela.
- 2026-12-16 — T09: `World.seedSpec` não precisou mudar: os cenários chegam a `spec_approved` pelo fluxo real da 011. `CliSession` ganhou `git`, `commitAll` e `hook`.
- 2026-12-16 — T10 a T12: RF-021 com 6 cenários e RF-022 com 11 (o hook ficou em dois: bloqueia e libera). Aceite completo: **17 failed, 298 passed**; os 17 falham com "Tool start_implementation not found". O passo do `dev` em RF-012 já passa: a primeira ferramenta do comando é o `get_issue_context`, que desde a 011 recusa com 422. O passo `→ implementing` de RF-014 passou a mandar repositório e branch.
- 2026-12-16 — T34 (adiantada): gitleaks 8.30.1 e osv-scanner 2.7.1, rodados num repositório temporário com um segredo inventado na hora e duas dependências vulneráveis. Saídas em `apps/mcp-server/tests/fixtures/` (segredo já redigido pelo gitleaks; caminho local trocado por `/repo`; corpo das vulnerabilidades reduzido a id, apelidos, severidade e resumo). **A severidade vem em `results[].packages[].groups[].max_severity`** (CVSS em texto, ex. "7.2"): não foi preciso perguntar. Achados: (a) o gitleaks com intervalo de commits inválido sai com **código 0** e relatório vazio, só com linhas `ERR` no stderr, e isso precisa contar como erro; (b) `--exit-code 10` separa vazamento (10) de falha; (c) o osv-scanner sai com 1 quando há vulnerabilidade e 128 sem pacote nenhum.
- 2026-12-16 — T13 a T16: antes, 22 testes do domínio falhando (funções e textos ausentes); depois, 427 passando. A paridade de `WORKFLOW_MESSAGES.invalidTransition` passou a usar outro par de estados, como os três testes previstos no plano.
- 2026-12-16 — T17 a T20: antes, 7 falhas (`relation "gate_runs" does not exist`, funções ausentes). `0021_gates` aplicada, revertida e reaplicada no banco local; `@issue-pilot/db` com 403 passando. `gate_runs.created_at` usa `clock_timestamp()`: com `now()` (hora do começo da transação), a gravação que esperou a trava da tarefa ficaria antes da que veio primeiro, e o "commit mais recente" sairia trocado.
- 2026-12-16 — T21 a T28: antes, 22 de 24 testes novos falhando (rotas 404, conferências ausentes); depois, os novos passam e `@issue-pilot/api` fecha com 791. Os testes da 009 que usavam `spec_approved → implementing` como transição genérica passaram a `spec_review → spec_generating`. Três textos de apoio além dos aprovados, **a confirmar**: "A tarefa {key} já tem a branch {branch}." (409), "O resultado não é da iteração atual dos quality gates (iteração {i})." (409) e os cinco motivos do 400 de um resultado contraditório (quem os lê é o agente do gate). Caso achado na execução: repositório desvinculado e vinculado de novo ganha outro id; a conferência de P7 só recusa se o repositório da spec ainda existe, senão a tarefa ficaria presa.
- 2026-12-16 — T29 a T33 e T37: antes, as suítes nem carregavam (módulos ausentes); depois, passam com Git real em pasta temporária e API simulada com memória. `start_quality_gates` **não** lê o contexto da tarefa (que a relê no Jira): usa `GET /spec` e o perfil do repositório, para quem já implementou poder rodar os gates com o Jira fora do ar, como o plano diz. Textos de apoio novos, **a confirmar**: branch da tarefa ausente nesta cópia, branch padrão ausente, branch errada aberta nos gates, commit fora da branch e "O {ferramenta} não terminou a verificação.".
- 2026-12-16 — T35 e T36: testes sobre as fixtures e um executor simulado; e a varredura rodada com os scanners reais: segredo e CVSS 9,8 novos → `failed`; só o que já existia → `passed`; base inválida → `error`. A base é varrida sempre que o `HEAD` tem algum achado (não só alto, como no plano): sem isso, uma vulnerabilidade média antiga sairia como nova no relatório.
- 2026-12-16 — T38 a T40: detecção de push em 18 formas e 12 falsos positivos que não podem barrar (`git stash push`, texto entre aspas, heredoc). O pacote do hook sobe sozinho e sai com 2 sem servidor. `@issue-pilot/mcp-server` lista 24 ferramentas.
- 2026-12-16 — T41 a T45: antes, 13 testes do plugin falhando (arquivos ausentes); depois, `@issue-pilot/mcp-server` com 344 passando e 2 pulados (já eram do cofre de outros sistemas). `claude plugin validate ./plugin` → "Validation passed with warnings" (o aviso pede a linha de instalação por marketplace no README, que ainda não existe).
- 2026-12-16 — T46, primeira execução completa: **313 passed, 2 failed**. Os 17 cenários novos passam. As duas falhas são de RF-014, "Transições inválidas" (`ready → implementing` e `done → implementing`): o cenário da 009 espera o texto geral, e o plano da 013 (item 3 do contrato) troca o texto para esse destino. **Parado à espera de decisão do Luigi.**
- 2026-12-16 — T47: `pnpm lint`, `pnpm typecheck`, `pnpm build` e `pnpm contract:check` passam. `pnpm test`: 19 tarefas com sucesso, 2.924 testes passando e 2 pulados (já eram). Duas execuções falharam antes: (a) 4 testes do MCP server com Git real passaram de 5 s com a máquina ocupada, e essas suítes ganharam prazo de 60 s; (b) `rules-consistency.test.ts` do worker estourou 15 s porque as suítes rodadas direto no pacote deixaram 310 regras de teste pendentes no banco local. Limpei só os tenants de teste criados hoje, com os critérios de `retire-test-ai-work.ts`. **Continuam pendentes cerca de 2.500 regras de teste de 8 a 15 de dezembro**, anteriores a esta sessão: religar o worker do compose em modo real as mandaria à Claude API.
- 2026-12-16 — T48 e T50: spec (status, o que mudou, limites, P9), notas nas specs 014 e 015, README das features, nove armadilhas novas e cinco corrigidas no `AGENTS.md`; roteiro manual escrito e ignorado pelo Git.
- 2026-12-16 — T46 e T49 seguem abertas até a decisão de P9.
- 2026-12-17 — P9 decidida por Luigi: vale o texto novo. RF-014 e a spec 009 ganharam a coluna "mensagem" nos exemplos; os 5 exemplos de "Transições inválidas" passam (antes, 2 falhavam).
- 2026-12-17 — Com autorização do Luigi, as 2.503 regras de teste ainda pendentes no banco local (tenants de 8 a 15/12, slug com sufixo aleatório) foram marcadas como conferidas. Nenhuma regra ativa segue pendente; `minha-empresa` não tinha nenhuma e não foi tocada.
- 2026-12-17 — P10: Luigi pediu a verificação sem dependência na máquina do dev, sem Java. Spec e plano revisados e aprovados, com as cinco escolhas de margem. Tarefas T52 a T65 escritas, aguardando aprovação.
- 2026-12-17 — Tarefas T52 a T65 aprovadas por Luigi ("aprovado, pode encerrar"). Com a mesma autorização, 91 documentos de teste na fila de indexação, 2 sem sugestão e 68 tarefas com sincronização pendente foram encerrados no banco local; `minha-empresa` não foi tocada e não sobrou nada pendente para as varreduras.
- 2026-12-17 — T52 a T54: PRD, ADR-0017, cinco cenários de segurança, osv.dev simulado em `tests/support/fake-osv.ts` e os textos. Antes, `gates-spec-texts` falhava por `secretFound` ausente; depois, passa. **Os cenários de aceite novos foram escritos antes do código, mas não rodados antes dele**: quem falhou primeiro foram os testes de unidade de cada parte.
- 2026-12-17 — T55 a T59: antes, 3 testes do Git falhando por função ausente e três suítes sem carregar por módulo ausente; depois, passam. Exemplos reais: npm (lockfile v1 a v3), pnpm 7, 8 e 9, yarn 1.22 e 4.6, uv e Poetry 2.5 rodados nesta máquina; Cargo (ripgrep 14.1.0), Gemfile (sinatra-recipes), Composer (composer 2.7.0) e NuGet (bitwarden/server 2023.2.0) reduzidos de projetos públicos; `go.mod` escrito à mão no formato oficial. Respostas do osv.dev gravadas em 2026-12-17. Os formatos inequívocos de `redactSecrets` são cobertos por exemplos próprios: o MCP server não pode importar o domínio.
- 2026-12-17 — T60 e T61: antes, 17 de 27 testes falhando; depois, todos passam. Os casos de ferramenta ausente ou com falha mudaram de `error` para a verificação própria, por decisão de P10.
- 2026-12-17 — T62: antes, 2 testes do plugin falhando; depois, passam. `claude plugin validate ./plugin` passa com o mesmo aviso de antes (README sem linha de marketplace).
- 2026-12-17 — T63, com o osv.dev real, num repositório com doze arquivos de dependências, uma chave privada, um token do GitHub, uma chave da AWS e uma senha, todos inventados na hora: as vulnerabilidades achadas são **as mesmas** do osv-scanner 2.7.1. Seis saem como altas só por ele: cinco do nokogiri sem CVSS e uma do jinja2 (`MODERATE`, CVSS 7,8). A verificação própria acusou os quatro segredos; o gitleaks 8.30.1, dois (chave privada e GitHub). Nenhum valor apareceu no resultado. Cerca de 4 s, contra 9 s dos scanners. Só antigos → `passed`; `pom.xml` → `passed` com aviso; sem rede → `error`.
- 2026-12-17 — T64: "O que mudou na execução de P10" na spec, armadilhas no `AGENTS.md` e roteiro manual sem o passo de instalação.
- 2026-12-17 — T65 e T46: `pnpm lint`, `pnpm typecheck`, `pnpm build` e `pnpm contract:check` passam; `pnpm test` com 19 tarefas, 3.051 testes passando e 2 pulados (já eram); aceite completo com **319 passed**, nenhuma falha.
- 2026-12-17 — T49, skill `verificacao`: (1) comandos, todos passam; (2) spec, cada cenário tem teste que passa, e o que ficou além do texto aprovado está em "O que mudou na execução"; (3) contrato válido, e P10 não muda a API nem o banco; (4) interface, não se aplica (CLI); (5) higiene, nenhum segredo real nem log esquecido, e `OSV_API_URL` é só de teste; (6) registro e `AGENTS.md` atualizados. Em aberto: T51 e os textos de apoio a confirmar.
- 2026-12-17 — Achado do roteiro manual (T51), KAN-16 do tenant `minha-empresa`: o feedback "Reverter ultima tarefa" no checkpoint 2 virou mudança de escopo (`impl_review → needs_info`), o PO a recusou e a tarefa foi a `ready`. O `/issue-pilot:spec` a levou a `spec_generating`, e o `spec-writer` parou duas vezes sem salvar (só leu o contexto: não havia feedback liberado, a v2 já cobria tudo, e o último comentário do Jira ainda pedia a validação do PO). Sem saída além do timeout de 2 h, que devolve a `ready`. Decisão do Luigi: a recusa volta ao checkpoint (Fase G).
- 2026-12-17 — T66: PRD (RF-020, cenário "Recusar no console"), glossário (25 transições), specs 009 e 012, plano da 012, `modelo-de-dados.md` e `openapi.yaml` (descrições de `decideScopeChange` e `transitionIssue`). O exemplo `needs_info → spec_review` de "Transições inválidas" (spec 009, RF-014 e os testes do domínio e da API) passou a ser uma transição válida de outro ator e virou `needs_info → spec_approved`. `pnpm contract:check` passa.
- 2026-12-17 — T67: antes, os dois cenários de recusa de RF-020 falhavam pelo estado ("PAG-42 não chegou a spec_review"/"impl_review"; recebido `ready`). A preparação do checkpoint 2 reaproveita a de RF-021.
- 2026-12-17 — T68: antes, 9 testes do domínio falhavam (5 da máquina de estados, 4 de `decideScopeChange`, que passou a devolver o destino); depois, 430 passam.
- 2026-12-17 — T69: `feedback-status-notices.test.ts` (novo) falhava em "aparece com a tarefa de volta ao checkpoint"; depois, 341 testes de contracts passam.
- 2026-12-17 — T70: antes, 4 casos de `scope-changes.test.ts` falhavam (a tarefa ficava em `needs_info`); depois, `scope-changes`, `feedback-application` e `workflow` passam (51 testes).
- 2026-12-17 — T71: `AGENTS.md` (25 transições; a recusa volta a `return_state`, nunca a `ready`). Os testes da API rodados direto no pacote deixaram 63 tenants `acme-*` fora da janela de limpeza do `pnpm test`, com o worker do compose no ar: marquei neles 39 regras como conferidas e 58 tarefas como `synced`, e desconectei 78 integrações, como faz a limpeza final. `pnpm lint` e `pnpm typecheck` passam. `pnpm test`: 18 de 19 tarefas passaram. No `mcp-server`, `spec-files.test.ts` (`lastCommit`, Git real, da 011) estourou os 5 s padrão com a máquina ocupada; a suíte ganhou o prazo de 60 s, como as outras com Git real, e o `mcp-server` passou inteiro de novo (401 passando, 2 pulados, já eram). Aceite completo: **320 passed** (o cenário novo incluído), nenhuma falha. Filas `rules` e `knowledge` vazias; nenhuma regra nem tarefa de teste pendente. Restam 102 versões indexadas sem sugestão em tenants de teste de 8 a 15 de dezembro, anteriores a esta sessão, que não toquei.
- 2026-12-17 — Fase G, skill `verificacao`: (1) comandos, todos passam; (2) spec 012, os dois cenários de recusa têm aceite que passa, e o resto está em casos da API e do domínio; nada além do decidido, fora o prazo de 60 s em `spec-files.test.ts`; (3) contrato, só as descrições de duas rotas mudaram, sem payload, código HTTP nem migração (`scope_changes.return_state` já existia); (4) interface, nenhuma tela nem texto mudou; (5) higiene, nenhuma variável nova nem log esquecido; (6) tarefas marcadas, status da spec 012 e `AGENTS.md` atualizados. Em aberto: T72 (KAN-16, com aprovação) e T51.
- 2026-12-17 — T72, aprovada pelo Luigi: a KAN-16 (`minha-empresa`) saiu de `spec_generating` para `impl_review` numa transação no banco, fora da máquina de estados (que não tem esse caminho), com `previous_state` nulo, a sincronização com o Jira `pending` e o evento `issue.transitioned` (ator `system`, `manual:fix`, `trigger: manual_fix`, `reason: scope_change_rejected`). A spec v2, os gates do ciclo 2 e a recusa do PO ficaram como estavam. O Jira é atualizado pela varredura `issues.sync.sweep` do worker do compose.
- 2026-12-17 — T51, roteiro manual (Luigi, Jira e Claude Code reais, repositório `branch-teste`, tarefa KAN-16): todos os passos feitos e aprovados. São eles: A (implementação até o checkpoint 2), B (delta do checkpoint 2), C (falha e correção), D (hook no Windows), E (sem os scanners, escalada e retomada) e F (sessão interrompida). Achado: a mudança de escopo recusada deixava a tarefa presa (Fase G, corrigida e verificada no mesmo dia).
- 2026-12-17 — Fase H (T73 a T78): `pnpm contract:check`, `lint`, `typecheck` e `test` (19 tarefas com sucesso) e o aceite completo (**320 passed**) passam, rodados em sequência com a árvore da Fase H.
- 2026-12-17 — Fase I, pedida por Luigi ("corrigir tudo") depois da terceira revisão independente. Antes, 32 testes novos ou mudados falhavam (1 do domínio, 3 de contracts, 28 do MCP server) e, numa releitura do hook, mais 3 (`powershell -exec bypass -c`, `-Comm` e `cmd //c`); depois, passam. Dois achados da revisão não procediam: com `git push --repo=origin <branch>` o Git toma a branch por remoto e falha, e `users.name` é obrigatório, então o comentário da escalada sempre tem o nome. A validação de nome de branch foi comparada com o `git check-ref-format` em 371 nomes: só difere em `@`, recusado de propósito.
- 2026-12-17 — Fase I, comandos: `pnpm contract:check`, `lint`, `typecheck`, `build` e `test` passam (19 tarefas, 3148 testes passando e 2 pulados). Aceite completo com **320 passed**, nenhuma falha (T84 e T85).
- 2026-12-17 — Textos de apoio das execuções (2026-12-16, P10) e da Fase I confirmados por Luigi ("confirmado").
