# Tarefas — Feature 005

> Gerado a partir de `plan.md` (aprovado em 2026-12-06). Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo. `[manual]` precisa do Luigi e da Claude API real (fora do CI). `[aprovação]` para até o Luigi aprovar.
> Pré-requisito: features 001 a 004 na main; `docker compose up -d postgres redis` para os testes; com o compose inteiro no ar, e2e com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`.

**Preparação do Luigi (só antes da T38):** `ANTHROPIC_API_KEY` no `.env` local e um tenant local para receber as regras de exemplo.

## Fase A — Contratos e testes

- [x] T01 Contrato OpenAPI, itens 1 a 11 do plano:
  - `Rule` com `conflicts`, `scopeName`, `approvedBy`, `approvedByName`, `approvedAt`, `createdAt`, `updatedAt` e `currentVersionId` obrigatório;
  - schema novo `RuleConsistencyWarning`, com propriedades explícitas (sem `allOf`);
  - `RuleVersion.createdByName`; descrição de `scopeId` em `RuleInput`;
  - `GET /rules`: quem lê, todos os status sem filtro, `effectiveForRepositoryId`, respostas 400 e 404;
  - `POST /rules`: resposta 404, textos de validação, permissão por escopo, projeto arquivado aceito;
  - `GET` e `PATCH /rules/{ruleId}`: visibilidade, escopo imutável, só `active`, sem mudança não versiona, resposta 409;
  - `POST /rules/{ruleId}/decision`: transições e 409; `GET .../versions`: ordem e regra arquivada;
  - `DELETE /repositories/{repositoryId}`: arquiva as regras do repositório.

  — **verificação:** `pnpm contract:check` passa
- [x] T02 [P] Modelo de dados, itens 1 a 8 do plano:
  - `rules`: `scope_id` sem FK e `CHECK`, `source_document_version_id` sem FK até a 006, `consistency_checked_version`, FK do aprovador, regras de edição, quem lê e quem escreve, arquivamento pelo desvínculo;
  - `rule_versions`: único, FKs compostas, somente inserção no banco;
  - `consistency_findings`: ids em ordem, único de achado aberto, regras de cálculo e de resolução;
  - `ai_usage_records`: `issue_id` sem FK até existir `issues`;
  - eventos `rule.approved`, `rule.rejected`, `rule.archived`; `rule.version_created` com `rule_version_ids`;
  - `Repository` (exclusão), nota dos seis enums, exceção em "Regras de integridade" e "Dados iniciais" com o comando do seed.

  — **verificação:** revisão do diff contra o plano; cada um dos 8 itens tem trecho correspondente
- [x] T03 `packages/contracts/src/rules.ts`: catálogos e rótulos, `ruleInputSchema`, `ruleSchema`, `ruleConsistencyWarningSchema`, `ruleVersionSchema`, `ruleListSchema`, `ruleVersionListSchema`, `listRulesQuerySchema`, `ruleDecisionSchema`, `RULE_MESSAGES`; exportação em `index.ts`. Teste primeiro, em `packages/contracts/tests/rules-parity.test.ts`:
  - paridade Zod × OpenAPI dos seis endpoints e dos schemas;
  - sem título → "Informe o título da regra."; escopo `project` sem `scopeId` → "Escolha o projeto em que a regra vale."; escopo `tenant` com `scopeId` recusado;
  - título e descrição aparados; limites (título com 2 e com 201 caracteres, descrição com 10001);
  - `effectiveForRepositoryId` com `status` diferente de `active` recusado na query;
  - `RULE_MESSAGES.conflictWarning("X", 2)` devolve "Possível conflito com a regra X (v2).".

  — **verificação:** `rules-parity.test.ts` falha por schema inexistente e passa depois
- [x] T04 Aceite, falhando:
  - `tests/acceptance/RF-009-regras.feature` com os 10 cenários da spec e `steps/regras.steps.ts`, cada step pendente apontando a tarefa que o implementa;
  - `rules`, `rule_versions`, `consistency_findings` e `ai_usage_records` nos exemplos de "RLS em todas as tabelas de negócio" de `RF-001`.

  Os steps de tela supõem rótulos que o mockup (T27) confirma. — **verificação:** `pnpm test:e2e` lista os 10 cenários novos e os 4 exemplos falhando pelo motivo esperado (rota 404, tabela inexistente, tela ausente); os demais continuam verdes
- [x] T05 [P] Testes do banco, escritos antes da migração:
  - as quatro tabelas em `BUSINESS_TABLES` de `isolation.test.ts`;
  - `packages/db/tests/rules.test.ts`: `CHECK` do escopo (tenant com `scope_id` e projeto sem `scope_id` recusados); único de versão por regra; único de achado aberto (o mesmo par resolvido pode ser gravado de novo); usuário e regra de outro tenant recusados pelas FKs compostas; `UPDATE` e `DELETE` recusados em `rule_versions` e `ai_usage_records`.

  — **verificação:** `pnpm test --filter @issue-pilot/db` falha por tabela inexistente

## Fase B — Backend

- [x] T06 [P] Domínio, ciclo de vida: catálogos e rótulos, `decideRule`, `canEditRule`, `ruleContentChanged`, `RuleEventType` e construtores dos quatro eventos, `ruleVersionIds` em `NewDomainEvent`. Teste primeiro, em `packages/domain/tests/rules.test.ts`:
  - `decideRule` nas 12 combinações de status e ação (3 válidas, 9 recusadas);
  - só `active` é editável;
  - mudança em título, descrição, categoria ou severidade conta; conteúdo igual não conta;
  - payload dos eventos sem título nem descrição.

  — **verificação:** `rules.test.ts` do domínio falha por função inexistente e passa depois
- [x] T07 [P] Domínio, escopo: `ruleAppliesToRepository`, `rulesCanApplyTogether`, `canManageRuleScope`, `canReadRuleScope`. Teste primeiro, em `packages/domain/tests/rule-scope.test.ts`:
  - efetivo: regra de tenant, do projeto do repositório e do próprio repositório valem; de outro projeto e de outro repositório não;
  - valem juntas: tenant × qualquer uma; projeto × repositório dele; dois projetos diferentes não; dois repositórios do mesmo projeto não;
  - gerenciar: permissão no tenant inteiro gerencia tudo; restrita ao projeto, só o projeto e os repositórios dele, e nunca regra de tenant;
  - ler: regra de tenant por qualquer usuário; de projeto e repositório só por quem enxerga o projeto.

  — **verificação:** `rule-scope.test.ts` falha por função inexistente e passa depois
- [x] T08 Migração `0007_rules` (`pnpm db:generate` + parte manual depois de `--> statement-breakpoint`) e `down/0007_rules.sql`; schemas `packages/db/src/schema/rules.ts` e `schema/ai.ts`: seis enums, quatro tabelas, FKs compostas, `CHECK`, únicos, índices, RLS `ENABLE` + `FORCE` com a policy `nullif(...)`, grants e triggers de somente inserção. — **verificação:** os testes da T05 e os quatro exemplos de `RF-001` passam; `pnpm db:migrate:down` seguido de `pnpm db:migrate` num banco limpo termina sem erro
- [x] T09 `rulesRepo`, escrita: `insertRule`, `insertSuggestedRule`, `addRuleVersion`, `setRuleStatus`, `archiveRepositoryRules`, `findRule`; `eventsRepo` gravando `rule_version_ids`. Teste primeiro, em `packages/db/tests/rules-repo.test.ts`:
  - criar grava a regra e a versão 1;
  - duas chamadas simultâneas de `addRuleVersion` geram as versões 2 e 3, sem repetição;
  - `setRuleStatus` só muda a partir do status esperado (corrida de duas decisões: uma vence);
  - `archiveRepositoryRules` arquiva só as ativas daquele repositório e devolve os ids.

  — **verificação:** `rules-repo.test.ts` falha por função inexistente e passa depois
- [x] T10 `rulesRepo`, leitura: `listRules` (filtros, visibilidade por projetos, paginação, `scopeName`, nomes de aprovador), `listEffectiveRules`, `listRuleVersions` (com nome do autor). Teste primeiro, no mesmo arquivo:
  - cada filtro e a combinação deles; total da paginação;
  - visibilidade: lista restrita a um projeto traz tenant, o projeto e os repositórios dele;
  - efetivas: só ativas de tenant, projeto e repositório; arquivada, recusada e sugerida fora;
  - `scopeName` nulo em repositório desvinculado; versões da mais nova para a mais antiga.

  — **verificação:** os casos novos de `rules-repo.test.ts` passam
- [x] T11 [P] `consistencyFindingsRepo` (`insertFinding`, `resolveFindingsForRule`, `listOpenFindingsForRules`), `aiUsageRepo.insertAiUsage`, `markConsistencyChecked`, `listRulesPendingConsistency` e o lookup sem tenant `listTenantsWithPendingConsistency` no `DbClient` (função definer com policy própria, como `security_definer_lookup`). Teste primeiro, em `packages/db/tests/consistency-repo.test.ts`:
  - achado repetido aberto não duplica; ids gravados em ordem;
  - resolver marca só os achados abertos que citam versões da regra;
  - `listOpenFindingsForRules` traz título e versão da outra regra;
  - pendentes: só regra ativa com versão conferida atrás da atual; o lookup sem tenant devolve só ids de tenant.

  — **verificação:** `consistency-repo.test.ts` falha por função inexistente e passa depois
- [x] T12 [P] `packages/ai`, base: `redactSecrets`, interface `RuleConsistencyJudge`, prompt `consistency/prompt.v1.ts`, juiz fake com `FAKE_AI_CONFLICTS` (inclui o par do cenário "Regras em conflito") e `createAiClients(env)`; `AI_PROVIDER` no `.env.example`. Teste primeiro, em `packages/ai/tests/`:
  - `redactSecrets` troca chave de API, token e bloco PEM por marcador e deixa texto comum intacto;
  - o prompt põe título e descrição das regras só no bloco de dados, nunca no texto de sistema;
  - o fake devolve conflito para o par fixo, nas duas ordens, e nada para os demais;
  - `AI_PROVIDER=fake` fora de `NODE_ENV=test` é recusado.

  — **verificação:** testes de `packages/ai` falham por módulo inexistente e passam depois
- [x] T13 `packages/ai`, adapter da Claude API: dependência `@anthropic-ai/sdk`, modelo de `ANTHROPIC_MODEL`, saída estruturada, consumo devolvido com `provider`, `model` e tokens. Antes de escrever, ler a referência da API (skill `claude-api`). Teste primeiro, com transporte simulado (sem rede):
  - interpreta a saída e devolve os conflitos;
  - recusa `ruleVersionId` que não estava entre as candidatas;
  - saída fora do formato vira erro, sem achado;
  - sem `ANTHROPIC_API_KEY` no modo real, erro claro no primeiro uso.

  — **verificação:** `anthropic.test.ts` falha por adapter inexistente e passa depois; `pnpm lint` confirma que o SDK só é importado em `packages/ai` (regra de lint acrescentada se faltar)
- [x] T14 `packages/rules`: `checkRuleConsistency` e `EXAMPLE_RULES`. Teste primeiro, em `packages/rules/tests/consistency.test.ts` (Postgres real, juiz fake):
  - par em conflito grava um achado com as duas versões atuais e um `ai_usage_records` com `operation = consistency_check`;
  - segunda execução para a mesma versão não chama o juiz;
  - regra não ativa não chama o juiz;
  - regras de projetos diferentes não entram como candidatas;
  - mais de 50 candidatas viram duas chamadas e dois registros de consumo;
  - falha do juiz não grava nada e deixa a versão pendente.

  — **verificação:** `consistency.test.ts` falha por função inexistente e passa depois
- [x] T15 API, fila: dependência `bullmq`, interface `RuleConsistencyQueue`, implementação no `infra` com `QUEUE_PREFIX`, fila fake em `apps/api/tests/helpers.ts`; `QUEUE_PREFIX` no `.env.example` e no `docker-compose.yml`. Teste primeiro, em `apps/api/tests/rules-queue.test.ts`:
  - o job leva `tenantId` e `ruleId`, com `jobId` pela versão;
  - erro ao enfileirar é engolido e logado sem a mensagem do erro.

  — **verificação:** `rules-queue.test.ts` falha por módulo inexistente e passa depois
- [x] T16 API, criar e ler: `RulesController` e `RulesService` com `POST /rules`, `GET /rules`, `GET /rules/{ruleId}`, `GET /rules/{ruleId}/versions`; `mappers.ts`; módulo registrado no `app.module.ts`. Teste primeiro, em `apps/api/tests/rules.test.ts`:
  - criar: 201, versão 1 ativa, evento `rule.version_created` com `rule_version_ids`, job enfileirado depois do commit;
  - validações com os textos da spec; `scopeId` de outro tenant ou de projeto sem acesso → 404; projeto arquivado aceito;
  - 403 `FORBIDDEN` para PO, Developer e Auditor antes da validação do corpo;
  - Tech Lead restrito: cria no próprio projeto e no repositório dele, 403 em regra de tenant, 404 em outro projeto;
  - leitura: filtros, paginação, visibilidade por papel e projeto, 404 de outro tenant, histórico com autor.

  — **verificação:** os casos de criação e leitura de `rules.test.ts` falham com 404 de rota e passam depois; cenários "Criar regra blocker" (parte de API) e "PO não gerencia regras" passam
- [x] T17 API, editar: `PATCH /rules/{ruleId}`. Teste primeiro, no mesmo arquivo:
  - mudança → versão 2, evento, job enfileirado, achados abertos da regra resolvidos;
  - sem mudança → 200, sem versão, sem evento, sem job;
  - trocar `scopeType` ou `scopeId` → 400; regra sugerida, recusada ou arquivada → 409;
  - duas edições simultâneas → versões 2 e 3;
  - permissão pelo escopo gravado.

  — **verificação:** os casos de edição passam
- [x] T18 [P] API, decisão: `POST /rules/{ruleId}/decision`. Teste primeiro, no mesmo arquivo:
  - `approve`: ativa, aprovador e data gravados, `sourceDocumentVersionId` mantido, evento `rule.approved`, job enfileirado;
  - `reject`: recusada, evento `rule.rejected`, sem job;
  - `archive`: arquivada, evento `rule.archived`, achados abertos resolvidos, versões continuam consultáveis;
  - cada ação fora do status esperado → 409; permissão pelo escopo gravado.

  — **verificação:** os casos de decisão passam; cenários "Recusar regra sugerida" e "Arquivar regra" (parte de API) passam
- [x] T19 API, efetivas e avisos: `effectiveForRepositoryId` e `conflicts` em `Rule`. Teste primeiro, no mesmo arquivo:
  - combinações de escopo do cenário da spec, com arquivada, recusada e sugerida fora;
  - `status` conflitante → 400; repositório inexistente ou sem acesso → 404; Developer com acesso ao projeto lê;
  - `conflicts` traz título, versão citada e explicação nas duas regras do achado;
  - aviso cuja outra regra o usuário não pode ler não aparece.

  — **verificação:** os casos novos passam; cenário "Regras efetivas para um repositório" passa
- [x] T20 [P] Desvínculo arquiva regras: `RepositoriesService.unlink` chama `archiveRepositoryRules` e grava um `rule.archived` por regra, com o motivo no payload. Teste primeiro, em `apps/api/tests/repositories.test.ts`:
  - regras ativas do repositório ficam arquivadas na mesma transação;
  - regras de tenant, de projeto e de outro repositório não mudam;
  - `scopeName` da regra arquivada vem nulo.

  — **verificação:** os casos novos de `repositories.test.ts` falham e passam depois
- [x] T21 [P] `catalog-parity.test.ts`: status, severidades, categorias, escopos e rótulos de regra iguais no domínio e em `packages/contracts`. — **verificação:** o teste falha com um catálogo trocado de propósito e passa com os dois iguais
- [x] T22 Worker, job de checagem: fila `rules` com `rules.consistency.check` (3 tentativas, espera crescente), `WorkerDeps` com o juiz, `QUEUE_PREFIX` no `main.ts`. Teste primeiro, em `apps/worker/tests/rules-consistency.test.ts`:
  - o processador chama `checkRuleConsistency` com os dados do job;
  - job desconhecido na fila só loga;
  - erro do juiz propaga (para o BullMQ tentar de novo) e o log não leva a mensagem do erro.

  — **verificação:** `rules-consistency.test.ts` falha por processador inexistente e passa depois
- [x] T23 [P] Worker, agendado diário `rules.consistency.sweep` (04:30 UTC): reenfileira regras ativas com versão pendente, tenant a tenant. Teste primeiro, no mesmo arquivo:
  - regra pendente é reenfileirada; regra já conferida e regra arquivada não;
  - o resumo logado traz só contagens.

  — **verificação:** os casos novos passam
- [x] T24 e2e com worker: `playwright.config.ts` sobe o worker com `AI_PROVIDER=fake`, `INTEGRATIONS_PROVIDER=fake` e `QUEUE_PREFIX` próprio, igual ao da API do teste (pelo `webServer`, se a versão aceitar esperar pela saída do processo; senão por `globalSetup`). — **verificação:** `tests/e2e/regras-job.spec.ts` cria pela API as duas regras do cenário de conflito e vê os avisos em `GET /rules` em até 30 s; com o compose no ar, o worker do compose não consome o job (conferido pelo prefixo)
- [x] T25 [P] Script `scripts/dev/seed-rules.ts` e `pnpm db:seed:rules --tenant <slug>`. Teste primeiro, em `apps/api/tests/seed-rules-script.test.ts` (como o do `create-tenant`):
  - grava as três regras ativas na versão 1, com evento e ator `system`;
  - segunda execução não duplica;
  - tenant inexistente e `NODE_ENV=production` falham com mensagem clara.

  — **verificação:** `seed-rules-script.test.ts` falha por script inexistente e passa depois
- [x] T26 Backend fechado: `pnpm lint && pnpm typecheck && pnpm test`. — **verificação:** saídas resumidas no Registro; nenhum import do Drizzle fora de `packages/db` nem do SDK fora de `packages/ai`

## Fase C — Frontend

- [x] T27 [aprovação] Mockup `design/telas/regras.html`, a partir da tabela de textos da spec e com o CSS base de `templates-de-tarefa.html`. Estados:
  - lista com filtros de severidade, categoria e status; lista vazia;
  - regra com aviso de conflito e a explicação;
  - diálogo "Nova regra" com a ajuda de severidade, escopo com seletor de projeto e de repositório, e os dois erros da spec;
  - edição com o escopo travado; histórico de versões com autor e data;
  - aba "Sugeridas pela IA ({n})" com Aprovar e Recusar; aba vazia;
  - arquivar com confirmação; regra de repositório desvinculado;
  - só leitura para quem não tem `rules.manage` no escopo.

  Textos fora da spec com selo "proposto". — **verificação:** Luigi aprova o mockup e os textos; registro no Registro
- [x] T28 [P] Menu: item **Regras** com `rules.manage` e `anyScope`, ícone no `app-shell`. Teste primeiro, em `apps/web/tests/menu.test.ts`: aparece para Tenant Admin, Tech Lead e Tech Lead restrito; não aparece para PO, Developer e Auditor. — **verificação:** `menu.test.ts` falha e passa depois
- [x] T29 Tela `/regras`, lista: `page.tsx`, `rules-screen.tsx`, `rule-options.ts`; abas com a contagem de sugeridas, filtros, selos de severidade e status (cor na borda ou no ícone, texto na cor normal), aviso de conflito, só leitura sem permissão. — **verificação:** casos de filtros, contagem e só leitura de `tests/e2e/regras.spec.ts` (escritos antes) falham por tela ausente e passam depois
- [x] T30 Tela, criar e editar: diálogo com o formulário, server actions de `POST` e `PATCH`, erros da API por campo, escopo travado na edição; esperar o diálogo fechar antes de navegar nos steps. — **verificação:** cenários "Criar regra blocker", "Campos obrigatórios", "Escopo de projeto sem projeto" e "Editar cria nova versão" (até a versão 2) passam
- [x] T31 [P] Tela, histórico de versões: diálogo com versão, autor e data (America/Sao_Paulo só na tela). — **verificação:** cenário "Editar cria nova versão" passa por inteiro; "Arquivar regra" abre o histórico da regra arquivada
- [x] T32 [P] Tela, sugeridas e arquivar: Aprovar, Recusar e Arquivar com server actions e avisos. — **verificação:** cenários "Aprovar regra sugerida", "Recusar regra sugerida" e "Arquivar regra" passam
- [x] T33 Cenário "Regras em conflito" pela tela: o step salva as duas regras e recarrega a lista até as duas mostrarem o aviso com título, versão e explicação. — **verificação:** o cenário passa com o worker da T24
- [x] T34 e2e da tela (`tests/e2e/regras.spec.ts`): axe sem violações sérias na tela, nos diálogos e nas duas abas, em tema claro e escuro; menu por papel; Tech Lead restrito sem ações em regra de tenant; desvincular o repositório arquiva a regra dele. — **verificação:** `regras.spec.ts` passa inteiro

## Fase D — Fechamento

- [x] T35 Todos os testes de aceite passando (RF-009 e os exemplos novos de RF-001), com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`. — **verificação:** saída do Playwright no Registro
- [x] T36 `pnpm lint && pnpm typecheck`, `pnpm test` e `pnpm build` verdes. — **verificação:** saídas resumidas no Registro
- [x] T37 [P] Compose: `docker compose up --build` sobe api e worker com as variáveis novas; criar uma regra pelo console e ver o job processado no log do worker (com chave) ou falhando com erro claro e a regra salva (sem chave). — **verificação:** resultado no Registro
- [x] T38 [manual] Roteiro com a Claude API real, num tenant local (não os de teste):
  - `pnpm db:seed:rules --tenant <slug>` e conferir as três regras na tela;
  - criar "Logs devem incluir o CPF para rastreio" e conferir o aviso nas duas regras e a explicação;
  - conferir a linha de `ai_usage_records` (modelo e tokens);
  - editar uma das duas para desfazer o conflito e conferir que o aviso some.

  Se o modelo devolver saída fora do formato ou conflito sem sentido, parar e trazer a resposta ao Luigi antes de mexer no prompt. — **verificação:** resultados no Registro
- [x] T39 Atualizar `spec.md` se algo mudou na execução (o mockup passa de "a criar" para aprovado); status → concluída; `specs/features/README.md` e `design/README.md` com o status; nota nas specs 006, 008 e 012 sobre o que a 005 deixou pronto (`insertSuggestedRule` e a FK pendente; `consistency_findings`; `listEffectiveRules` e `packages/ai`). — **verificação:** diff revisado
- [x] T40 Adicionar ao `AGENTS.md` o comando do seed e as armadilhas novas (no mínimo: `AI_PROVIDER=fake` só em teste; `QUEUE_PREFIX` e o worker do compose; `scope_id` de regra sem FK e o arquivamento no desvínculo; checagem de consistência depois do commit com agendado diário; `rule_versions` e `ai_usage_records` somente inserção). — **verificação:** diff revisado
- [x] T41 Rodar a skill `verificacao` e registrar o resultado. — **verificação:** resultado no Registro

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-06 — Spec aprovada pelo Luigi. Preparação: branch `feat/005-regras` criada a partir da `main` atualizada (a 004 entrou pelo PR #5).
- 2026-12-06 — Antes do plano, sete perguntas foram decididas por ele, seguindo as recomendações (spec › Decisões registradas, Q1 a Q7):
  - mockup criado na fase de frontend e aprovado antes da tela;
  - `source_document_version_id` sem FK até a 006; regra sugerida inserida por repositório de `packages/db`;
  - desvincular o repositório arquiva as regras dele; regra de projeto arquivado continua valendo e editável;
  - permissão por escopo como nos templates da 004; leitura pela visibilidade do projeto; menu só para quem tem `rules.manage`;
  - escopo imutável, `PATCH` só em regra ativa, sem mudança não versiona;
  - job de consistência também na aprovação, comparando só regras que podem valer juntas;
  - seed como comando que grava as três regras num tenant existente.
- 2026-12-06 — Plano aprovado pelo Luigi, sem ressalvas, com estas decisões:
  - dependências novas: `@anthropic-ai/sdk` em `packages/ai` e `bullmq` em `apps/api`;
  - sem ADR novo (o ADR-0007 cobre a IA no worker);
  - variáveis novas `AI_PROVIDER` e `QUEUE_PREFIX`; o e2e sobe o worker com o juiz fake;
  - `consistency_checked_version` e agendado diário para reprocessar checagens perdidas;
  - campos novos em `Rule` e `RuleVersion` e eventos `rule.approved`, `rule.rejected`, `rule.archived`;
  - o aviso de conflito aparece ao recarregar a lista, sem tempo real;
  - regras de exemplo: compliance/bloqueante, segurança/bloqueante e arquitetura/aviso, no escopo do tenant.
- 2026-12-06 — Tarefas aprovadas pelo Luigi ("prossiga"); execução iniciada.
- 2026-12-06 — T01: OpenAPI com os 11 itens do plano; `pnpm contract:check` passa.
- 2026-12-06 — T02: modelo de dados com os 8 itens do plano (revisão do diff).
- 2026-12-06 — T03: `rules-parity.test.ts` falhava nos 29 testes (schemas inexistentes) e passa; `packages/contracts` com 147 testes verdes. Além da lista:
  - texto fora da spec: "Escolha o repositório em que a regra vale." (`RULE_MESSAGES.noRepository`), para o escopo `repository` sem repositório; a descrição do `POST /rules` no OpenAPI cita os dois textos. Entra no mockup com selo "proposto", junto de `RULE_MESSAGES.immutableScope`;
  - título vazio leva o texto da spec; título com 1 ou 2 caracteres leva a mensagem padrão de tamanho mínimo.
- 2026-12-06 — T04: `RF-009-regras.feature` com os 10 cenários e `steps/regras.steps.ts`. Rodando só "Regras" e "RLS em todas" (`-g`), com `E2E_WEB_PORT=3100 E2E_API_PORT=3101`: os 4 exemplos novos de `RF-001` falham com `relation "<tabela>" does not exist`; "PO não gerencia regras" falha com 404 no lugar de 403 (rota inexistente); os outros 9 cenários ficam pendentes (fixme) apontando a tarefa que os implementa; os 11 exemplos antigos passam. O step "um evento {string} é gravado" já existia (`usuarios.steps.ts`) e é reaproveitado.
- 2026-12-06 — T05: as quatro tabelas em `BUSINESS_TABLES`; `rule_versions` e `ai_usage_records` ficam fora do teste genérico de "não altera nem apaga" (somente inserção, como `domain_events`) e ganham teste próprio em `packages/db/tests/rules.test.ts`. Os 13 testes novos e o `isolation.test.ts` falham por tabela inexistente.
- 2026-12-06 — T06/T07: `packages/domain/tests/rules.test.ts` e `rule-scope.test.ts` falhavam (13 testes, `canManageRuleScope is not a function` e afins, com as funções ainda sem exportar) e passam; domínio com 145 testes verdes. `decideRule` devolve o novo status e lança `DomainError("CONFLICT")` nas 9 combinações inválidas; `ruleDecisionSource` dá o status de partida para a gravação condicional. O escopo usado pelo domínio (`RuleScope`) já leva o projeto resolvido: nulo no tenant e em repositório desvinculado.
- 2026-12-06 — T08: migração `0007_rules` gerada pelo drizzle-kit, com a parte manual (RLS nas quatro tabelas, `REVOKE` e triggers de somente inserção, função definer do agendado) e o down. `pnpm db:migrate`, `pnpm db:migrate:down` e `pnpm db:migrate` de novo terminam sem erro no banco local; os 13 testes da T05 e o `isolation.test.ts` passam (68 testes). Além da lista:
  - a função `tenants_with_pending_rule_consistency()` e a policy `security_definer_lookup` em `rules` (previstas para a T11) entraram nesta migração, para não abrir uma segunda;
  - o trigger de somente inserção usa uma função genérica nova (`reject_append_only_change`, com o nome da tabela na mensagem); a de `domain_events` não foi tocada;
  - `rule_versions` ganhou o único `(tenant_id, id)`, para futuras FKs compostas (spec, feedback).
- 2026-12-06 — T09/T10/T11 (feitas em bloco): `rules-repo.test.ts` e `consistency-repo.test.ts` falhavam em 17 testes (`rulesRepo`, `aiUsageRepo` indefinidos) e passam (26 testes); `packages/db` com 197 testes verdes. Além da lista:
  - `rulesRepo.listActiveRules` (candidatas da checagem) e `aiUsageRepo.listAiUsage` (leitura para os testes);
  - `listOpenFindingsForRules` devolve também o escopo da outra regra, para a API esconder aviso de regra que o usuário não pode ler;
  - a lista sai em ordem de título (sem diferenciar maiúsculas); as efetivas, por escopo (tenant, projeto, repositório) e depois por título.
- 2026-12-06 — T12: testes de `packages/ai` falhavam em 13 casos (`redactSecrets is not a function`, `FakeRuleConsistencyJudge is not a constructor`) e passam (27). `AI_PROVIDER` no `.env.example`. `redactSecrets` troca chaves `sk-`, AWS, GitHub, Slack, JWT, bloco PEM, senha em URL de conexão e `chave = valor` com nome de credencial; o prompt escapa `<` e `>` do conteúdo, para a regra não fechar o bloco de dados.
- 2026-12-06 — T13: adapter da Claude API (`@anthropic-ai/sdk` 1.17, `messages.parse` com saída estruturada por schema Zod). **Desvio do teste primeiro:** o adapter foi escrito junto da T12, porque `createAiClients` depende dele; os 10 testes de `anthropic.test.ts` vieram depois e foram conferidos por mutação (com as três validações desligadas, 5 deles falham; religadas, passam). Regra de lint nova: `@anthropic-ai/*` e `voyageai` só em `packages/ai` (conferida com um arquivo de sonda em `packages/rules`). Decisões:
  - modelo de `ANTHROPIC_MODEL` (o `.env.example` já traz `claude-sonnet-5-5`); sem a variável, `claude-opus-5-5`;
  - a requisição não define `thinking` nem `effort` (padrões do modelo), para funcionar com qualquer modelo configurado;
  - sem fallback de recusa no servidor (é beta e depende do modelo): recusa, corte por tamanho e saída fora do formato viram `AiOutputError`, o job tenta de novo e a versão fica pendente para o agendado;
  - sem candidatas, o adapter não chama a API.
- 2026-12-06 — T14: `packages/rules/tests/consistency.test.ts` falhava em 10 testes (`checkRuleConsistency is not a function`) e passa. Além da lista:
  - as chamadas ao modelo ficam fora de transação; os achados, o consumo e a versão conferida são gravados juntos depois;
  - se a regra muda durante o julgamento, o consumo é gravado e o achado não (`skipped: stale`); a versão nova tem a própria checagem;
  - se um lote falha depois de outros responderem, o consumo dos que responderam é gravado antes de o erro subir.
- 2026-12-06 — T15: `rules-queue.test.ts` falhava por módulo inexistente e passa (5 testes, um deles contra o Redis real com prefixo próprio). Nome da fila, dos jobs, formato, id (`rule-consistency_<ruleId>_v<versão>`, sem ":") e opções do job ficam em `packages/domain/src/rules/jobs.ts`, para a API não importar `packages/rules` (que traz `packages/ai`). `QUEUE_PREFIX` no `.env.example`; o `docker-compose.yml` não precisou mudar (o `env_file: .env` já repassa a variável). O job sai da fila ao terminar, com sucesso ou falha, para a varredura poder reenfileirar a mesma versão.
- 2026-12-06 — T16 a T19 (feitas em bloco): `apps/api/tests/rules.test.ts` falhava em 27 dos 28 testes com 404 de rota e passa inteiro. Ajustes:
  - id de rota que não é uuid devolve 404 (convenção do `uuidParam` do projeto), não 400; o teste foi corrigido;
  - ordem no `PATCH`: permissão, escopo (400), status (409), mudança;
  - nas efetivas, os filtros de severidade e categoria e a paginação são aplicados em memória;
  - `rule.archived` leva `reason: manual`; `rule.approved` e `rule.rejected` levam `sourceDocumentVersionId`;
  - texto fora da spec: "O título precisa ter ao menos 3 caracteres." (`RULE_MESSAGES.titleTooShort`), além de "Só regras ativas podem ser editadas." e "Esta regra já foi decidida. Atualize a lista." nos 409. Entram no mockup com selo "proposto".
- 2026-12-06 — T20: os dois casos novos de `repositories.test.ts` falhavam (regra continuava ativa) e passam. O desvínculo arquiva as regras antes de apagar o repositório, resolve os achados abertos delas e grava `rule.archived` com `reason: repository_unlinked`, o id e o nome do repositório.
- 2026-12-06 — T21: `catalog-parity.test.ts` com os catálogos de regra; com um status trocado de ordem e um rótulo alterado em `packages/contracts`, os dois testes novos falham; restaurado, passam.
- 2026-12-06 — T22/T23: `apps/worker/tests/rules-consistency.test.ts` falhava por módulo inexistente e passa (7 testes; worker com 16). `listRulesPendingConsistency` passou a devolver a versão junto do id (a varredura precisa dela para o id do job). O `main.ts` usa `QUEUE_PREFIX` nas filas e nos workers e cria o juiz com `createAiClients`.
- 2026-12-06 — Parcial da T26: `pnpm lint`, `pnpm typecheck` e `pnpm test` verdes (domínio 146, contratos 148, integrações 128, IA 37, regras 10, banco 197, worker 16, API 325, web 13, config 7).
- 2026-12-06 — T25: `seed-rules-script.test.ts` falhava por script inexistente e passa (7 testes). `pnpm db:seed:rules --tenant <slug>` chama `seedExampleRules` (`packages/rules`): regras ativas na versão 1, sem autor, evento com ator `system` e `actorId` "db:seed:rules"; título já existente numa regra de tenant (sem diferenciar maiúsculas) é pulado. `identityRepo.findTenantBySlug` é novo. O pacote raiz ganhou `@issue-pilot/rules` como dependência de desenvolvimento.
- 2026-12-06 — T24: `tests/e2e/regras-job.spec.ts` falhava por tempo esgotado (sem worker, nenhum aviso em 30 s) e passa em menos de 1 s com o worker no ar. O Playwright 1.65 aceita `webServer.wait.stdout`: o worker sobe pelo `webServer`, esperando a linha "worker pronto", com `AI_PROVIDER=fake` e `QUEUE_PREFIX=e2e` (o mesmo da API do teste). `pnpm test:e2e` passou a compilar também o worker. Conferido no Redis: depois da execução, a fila `bull:rules` (a do compose) fica vazia e só a `e2e:rules` tem o agendado.
  - A primeira execução do teste, ainda sem o prefixo, deixou dois jobs de tenants de teste na fila `bull:rules` do Redis local; foram removidos (a fila só tinha esses dois).
- 2026-12-06 — T26: `pnpm lint`, `pnpm typecheck` e `pnpm test` verdes (domínio 146, contratos 148, integrações 128, IA 37, regras 10, banco 197, worker 16, API 332, web 13, config 7). Nenhum import do Drizzle fora de `packages/db` nem do SDK da Anthropic fora de `packages/ai` (regras de lint).
- 2026-12-06 — T28: três testes de `menu.test.ts` falhavam (o item não existia; dois testes antigos listavam o menu exato do Tech Lead e do Tenant Admin e foram atualizados) e passam. Item **Regras** (`/regras`, ícone de balança) depois de Templates de tarefa, com `anyScope`.
- 2026-12-06 — T27: mockup `design/telas/regras.html` escrito e aguardando a aprovação do Luigi (tarefa ainda aberta). Conferido em navegador sem interface (claro, escuro e largura de celular), sem erro de script. Decisões de tela embutidas, para confirmar:
  - duas abas: "Regras" e "Sugeridas pela IA ({n})"; a lista de regras abre com o filtro de status em "Ativas", e as arquivadas e recusadas aparecem ao trocar o filtro;
  - cada regra é um item com título, versão, severidade, categoria, escopo, descrição e as ações Histórico, Editar e Arquivar; a cor da severidade fica só no ponto, com o texto na cor normal;
  - escopo escrito como "Toda a empresa", "Projeto {nome}", "Repositório {dono/nome}" e "Repositório desvinculado";
  - o aviso de conflito fica dentro do item da regra, com a explicação logo abaixo;
  - formulário em diálogo: título, descrição, categoria, severidade (com a ajuda da spec) e escopo por opção, com seletor de projeto e, no escopo de repositório, de repositório do projeto escolhido; na edição o escopo fica travado e uma nota diz qual versão será criada;
  - arquivar e recusar pedem confirmação (não têm volta); aprovar é direto;
  - regra aprovada mostra "Sugerida pela IA · aprovada por {nome} em {data}"; na fila, a origem aparece como "Sugerida a partir de um documento da Base de conhecimento." até a 006 trazer o nome e a versão do documento;
  - histórico em diálogo, da versão mais nova para a mais antiga, com autor, data e o conteúdo de cada versão;
  - paginação com "Anterior" e "Próxima";
  - Tech Lead restrito vê as regras da empresa sem ações, com um aviso; quem abre o endereço sem `rules.manage` vê tudo só para leitura, sem "Nova regra".
- 2026-12-06 — T27: mockup aprovado pelo Luigi ("aprovado"), com as decisões de tela e os textos "proposto" listados acima.
- 2026-12-06 — T29 a T34: `tests/e2e/regras.spec.ts` (6 testes) e os steps de tela de `regras.steps.ts` foram escritos antes da tela. Antes: 14 falhas, todas por tela ausente (`/regras` sem o título "Regras"); o teste do job, "Regras efetivas para um repositório" e "PO não gerencia regras" já passavam. Depois: os 17 passam (6 da tela, 10 cenários de RF-009 e o do job). Tela em `apps/web/app/(console)/regras/` (`page.tsx`, `rules-screen.tsx`, `actions.ts`, `rule-options.ts`). Decisões da execução:
  - aba, filtros e página vêm da query (`?aba=sugeridas&severidade=&categoria=&status=&pagina=`); 20 regras por página; página além da última volta para a última;
  - status "Todos" traz todos os status, inclusive as sugeridas, com o selo "Sugerida" e só a ação Histórico (aprovar e recusar ficam na aba própria). O contrato só filtra por um status, então separar as sugeridas pediria mudar a API;
  - "Nenhuma regra cadastrada." só aparece quando não há regra em status nenhum (fora as sugeridas); com regras só arquivadas ou recusadas, os filtros continuam à vista;
  - o alvo do escopo (projeto, repositório) é conferido na tela com os textos do contrato; título e descrição são validados pela API e o erro aparece no campo;
  - o seletor de projeto só lista projetos ativos em que o usuário gerencia regras; os repositórios são carregados ao escolher o projeto;
  - quem gerencia regras só de alguns projetos: a página lê os repositórios desses projetos para saber quais regras de repositório ele pode editar (`Rule` não traz o projeto do repositório);
  - o histórico mostra o título da versão só quando difere do atual;
  - texto novo, fora da spec e do mockup: "Descreva a regra." para descrição vazia (`RULE_MESSAGES.noDescription`; antes a API devolvia a mensagem genérica do Zod). O caso novo em `apps/api/tests/rules.test.ts` falhava com a mensagem genérica e passa. **A confirmar pelo Luigi.**
- 2026-12-06 — T35: a primeira execução completa teve 5 falhas. (1) Os quatro exemplos novos de RF-001 (`rules`, `rule_versions`, `consistency_findings`, `ai_usage_records`) falhavam porque o cenário não semeava linhas nessas tabelas: `isolamento.steps.ts` passou a gravar duas regras, um achado e um consumo por tenant. (2) O teste de acessibilidade da tela falhava de forma intermitente: o axe rodava com o mouse sobre "Salvar regra", e o hover do botão primário (`bg-primary/90`, componente compartilhado e anterior à 005) dá 4,46:1; o teste tira o mouse antes de analisar. O hover do botão primário não foi alterado (fica como observação para o design). Depois: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` com 131 passando e 2 pulados (os `@fixme` que dependem das features 007 e 010, já existentes), em quatro execuções seguidas.
- 2026-12-06 — T36: `pnpm lint`, `pnpm typecheck`, `pnpm test` (domínio 146, contratos 148, integrações 128, IA 37, regras 10, banco 197, worker 16, API 332, web 14, config 7) e `pnpm build` verdes.
- 2026-12-06 — T37 (parcial, tarefa aberta): `docker compose up --build -d` subiu api, worker e web saudáveis; o worker loga "worker pronto" com as filas `integrations` e `rules` e o prefixo `bull`; `/regras` responde (redireciona para o login) e `/api/health` devolve 200. O `.env` local já tem `ANTHROPIC_API_KEY`; `AI_PROVIDER` e `QUEUE_PREFIX` não estão nele e valem os padrões. Criar a regra pelo console e ver o job no log do worker **não foi feito**: o console do compose pede o login da WorkOS. Fica junto do roteiro da T38.
- 2026-12-06 — T38: não executada (manual; depende do login do Luigi e de um tenant local).
- 2026-12-06 — T38 (tentativa do Luigi): a regra "Logs devem incluir o CPF…" foi criada pelo console e o job chegou ao worker do compose (isso cobre a segunda metade da T37), mas as três tentativas falharam com `BadRequestError`. Reproduzido no contêiner do worker com o mesmo adapter e regras de exemplo: a Claude API responde 400 `invalid_request_error`, "Your credit balance is too low to access the Anthropic API". É saldo da conta da chave, não o formato da requisição. Nenhum aviso nem linha de `ai_usage_records` foi gravado; a regra ficou com a versão pendente, que a varredura diária (04:30 UTC) reenfileira. T38 segue aberta até haver crédito. Observação: o log do worker só traz o nome do erro, o que não distingue saldo de requisição inválida.
- 2026-12-06 — Luigi respondeu "aprovado" às decisões pendentes: texto "Descreva a regra."; status "Todos" inclui as sugeridas; regra nova só em projeto ativo. O hover do botão primário (4,46:1) não foi alterado.
- 2026-12-06 — Conferência visual: capturas da tela pelo ambiente de teste (lista com conflito, nova regra com erro, editar, histórico, arquivar, sugeridas, tema escuro e largura estreita) comparadas com o mockup; sem diferença de texto ou de estrutura. O spec temporário usado para as capturas foi removido.
- 2026-12-06 — T39: `spec.md` com o mockup aprovado, as decisões da execução e o status "implementada; falta o roteiro manual (T38)" — o status "concluída" fica para depois da T38. `specs/features/README.md` e `design/README.md` atualizados; nota "Deixado pronto pela 005" nas specs 006, 008 e 012.
- 2026-12-06 — T40: `AGENTS.md` com o comando `pnpm db:seed:rules` e sete armadilhas novas (IA no servidor, `QUEUE_PREFIX`, escopo sem FK e desvínculo, checagem depois do commit, tabelas somente inserção, tela Regras, axe com hover).
- 2026-12-06 — T41 (skill `verificacao`):
  - Comandos: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (131 passam, 2 pulados já existentes) e `pnpm contract:check` passam.
  - Spec: os 10 cenários de RF-009 têm teste de aceite e passam. Fora da tabela de textos: os textos do mockup aprovado e "Descreva a regra." (a confirmar).
  - Contrato: a tela usa as seis rotas de `/rules` e `GET /projects/{id}/repositories` como estão no `openapi.yaml`; nenhuma mudança de contrato nesta fase.
  - Interface: conferida por capturas no ambiente de teste, inclusive em largura estreita; não foi aberta no console real (login da WorkOS).
  - Higiene: `AI_PROVIDER` e `QUEUE_PREFIX` no `.env.example`; nenhum `console.log` fora da saída do script de seed; `.env` fora das mudanças.
  - Em aberto: T37 (regra pelo console do compose) e T38 (roteiro com a Claude API real); confirmar "Descreva a regra."; hover do botão primário com contraste 4,46:1.
- 2026-12-07 — T38 concluída, tenant local `minha-empresa`, `claude-sonnet-5-5`, depois de pôr crédito na conta:
  - seed com as três regras de exemplo, conferidas na tela pelo Luigi;
  - versão 2 de "Logs devem incluir CPF para rastreio": o worker achou 1 conflito, com "Nunca registrar dados pessoais em logs". A explicação, em pt-BR, faz sentido: uma regra obriga CPF nos logs e a outra proíbe dado pessoal, CPF incluído, e manda usar identificador interno. O aviso apareceu nas duas regras. `ai_usage_records`: `consistency_check`, `anthropic`, 1378 tokens de entrada e 143 de saída;
  - versão 3 ("Logs devem ser escritos em letra maiscula"): o aviso foi encerrado (`resolved_at` 00:20:46 UTC) e a checagem nova não achou conflito (`findings: 0`; 1384 tokens de entrada e 12 de saída). `consistency_checked_version` = 3 e o aviso sumiu da tela;
  - saída sempre no formato; nada a mudar no prompt.
- 2026-12-07 — Revisão independente (rubrica de `docs/rubricas-revisao.md`) e correções pedidas pelo Luigi ("corrija tudo"):
  - consumo de IA: o `AiOutputError` leva o consumo da resposta descartada (recusa, corte, formato), e `checkRuleConsistency` grava o consumo de toda chamada respondida numa transação própria, antes dos achados (constituição §2);
  - adapter: `beta.messages.create` com leitura do JSON depois de conferir o `stop_reason` (antes, o `parse` do SDK lançava erro com trecho da saída do modelo, que ia para o `failedReason` do BullMQ); fallback no servidor (`fallbacks: "default"`); `effort: "high"` explícito; modelo padrão alinhado ao `.env.example` (`claude-sonnet-5-5`); uma linha de consumo por modelo que respondeu;
  - prompt `v2`: candidatas por chave curta (`c1`, `c2`…) restrita pela saída estruturada; explicação vazia recusada e longa cortada em 1000 caracteres;
  - teto de falhas: migração `0008_rule_consistency_failures` (`rules.consistency_failures`, função da varredura com `max_failures`); 6 respostas descartadas tiram a versão da varredura diária, com aviso no log; versão nova, aprovação e checagem concluída zeram;
  - corrida worker × edição: achado gravado com as duas regras travadas (`FOR SHARE`);
  - backoff do job de 5 s para 60 s (1 e 2 minutos entre as tentativas);
  - fila da API: espera de no máximo 2 s pelo Redis e fila descartada depois de uma falha;
  - contrato: `POST /rules/{id}/decision` documenta o 400; 409 com os textos em `RULE_MESSAGES`;
  - lint: `apps/api` e `apps/web` não importam `@issue-pilot/ai` nem `@issue-pilot/rules`; no compose, a api e o web recebem `ANTHROPIC_API_KEY` vazia;
  - console: botões desabilitados durante a ação, corrida do seletor de repositórios, alerta limpo ao navegar, abas com setas/Home/End, sem buscar projetos para quem não gerencia regras;
  - testes novos: axe em Arquivadas, Recusadas, só leitura e Tech Lead restrito; Tech Lead restrito na fila de sugeridas; aceite "Arquivar" e "Recusar" pelas regras efetivas de um repositório; consumo e teto no worker e em `packages/rules`; trava concorrente no banco;
  - **a aprovar pelo Luigi:** os textos fora da tabela que estão no mockup com o selo "proposto · pendente" ("Escolha o repositório em que a regra vale.", "O título precisa ter ao menos 3 caracteres.", os 409 "Só regras ativas podem ser editadas.", "Esta regra já foi decidida. Atualize a lista.", "Só regras sugeridas podem ser aprovadas/recusadas.", "Só regras ativas podem ser arquivadas.", "Usuário removido", "Carregando…", o aviso restrito no plural e o nome do escopo no diálogo de edição).
- 2026-12-07 — Textos da revisão aprovados pelo Luigi ("aprovado"): o selo "proposto · pendente" virou "proposto" no mockup, e o comentário de `RULE_MESSAGES` e a spec (Decisões da execução) foram atualizados.
- 2026-12-07 — Segunda revisão independente: ressalvas corrigidas a pedido do Luigi ("corrigir ressalvas"), com as decisões registradas na spec (Decisões da execução):
  - desvínculo de repositório: trava a linha do repositório (`FOR UPDATE`), arquiva as ativas e recusa as sugeridas de escopo `repository` (`retireRepositoryRules`, `rule.rejected` com `reason: repository_unlinked`); criar e aprovar regra de repositório travam a linha em `share`, então não sobra regra ativa nem sugerida de repositório apagado; contrato (`DELETE /repositories/{id}`), modelo de dados e AGENTS.md atualizados;
  - textos de 400 da API ("Regra de escopo tenant não leva projeto nem repositório.", "As regras efetivas de um repositório são sempre as ativas.") aprovados e movidos para `RULE_MESSAGES`;
  - "Nenhuma regra ativa." no filtro padrão sem resultado (mockup com o estado "Sem regras ativas"); "Histórico" da sugerida no filtro Todos mantido (só leitura);
  - console: ids das server actions com `encodeURIComponent`; todos os erros de campo da API aparecem no formulário;
  - testes: textos dos 409 e do título curto na API; sugerida recusada no desvínculo (API) e trava do repositório (banco, sem tempo fixo); espera fixa de 300 ms em `consistency-repo.test.ts` trocada por consulta ao `pg_stat_activity`; o passo "um evento … é gravado" do aceite confere a regra e a versão criadas; e2e de "Nenhuma regra ativa."; `boundaries.test.ts` carrega o ESLint num `beforeAll` (o primeiro teste estourava 5 s).
