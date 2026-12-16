# Tarefas — Feature 016

> Escritas a partir de `plan.md` (revisão aprovada em 2026-12-15). Cada tarefa tem o teste primeiro e uma verificação concreta; o teste novo precisa falhar pelo motivo esperado antes da implementação. `[P]` = pode rodar em paralelo com a anterior. Mudou o contrato? O arquivo vem antes do código.

**Pré-condição (cumprida em 2026-12-15):** 012 mergeada (PR #14); branch `feat/016-conta-jira-primeiros-passos` igual à main (`df2d5da`).

**Antes dos testes:** só Postgres e Redis do compose no ar; worker do compose parado.

## Fase 0 — Conferência com a Atlassian

- [x] T01 (usuário, com passo a passo) Adicionar a "User Identity API" com `read:me` ao app OAuth e conferir, com o Jira real: (a) a autorização aceita só o escopo `read:me`; (b) `GET /me` devolve `account_id` e `name`; (c) depois desse consentimento, a integração do tenant conectada pela mesma conta continua funcionando ("Testar conexão" e renovação do token). **Verificação:** os três resultados anotados no Registro. Se (a) ou (c) falhar, **parar**: plano B (segundo app OAuth) volta para aprovação.

## Fase A — Contrato e testes de aceite que falham

- [x] T02 ADR-0016 (contas externas vinculadas pelo próprio usuário; substitui a Q9; inclui a regra da P11). Linha Q9 de `product.md`. **Verificação:** `./scripts/check-placeholders.sh` sem pendência no arquivo.
- [x] T03 `contracts/openapi.yaml` (12 itens do plano) e `contracts/modelo-de-dados.md` (6 itens). **Verificação:** `pnpm contract:check`.
- [x] T04 Linha "Aviso da lista — sem conta vinculada" na tabela da spec 010, com o texto novo. **Verificação:** `issues-spec-texts.test.ts` falha (o código ainda tem o texto antigo).
- [x] T05 Zod: `linked-accounts.ts`, `first-steps.ts`, `identity.ts` (`PATCH /users` estrito, `issueTrackerAccountLinked`, `Me.consoleUrl`), textos da spec 016 e `accountNotLinked` com o endereço do console. **Verificação:** paridade e textos × tabela falham antes e passam depois, com o teste da T04; `pnpm --filter @issue-pilot/contracts test`. O typecheck dos apps só fecha na T18.
- [x] T06 `RF-029-contas-vinculadas.feature` (13 cenários), com os steps; sai "Admin informa a conta do Jira" do RF-003, substituído pelos novos. **Verificação:** os 13 falham pelo motivo esperado (rota 404 ou tela ausente), anotado no Registro.
- [x] T07 [P] `RF-030-primeiros-passos.feature` (8 cenários), com os steps. **Verificação:** os 8 falham pelo motivo esperado; o que passar antes do código é anotado e explicado.

## Fase B — Backend

- [x] T08 Migração `0020_linked_accounts` e `down`: colunas de `users` e `issues`, correção de dados com o `FORCE ROW LEVEL SECURITY` desligado e religado, índice único parcial. Contar antes os vínculos afetados no banco local. **Verificação:** teste da correção (desativado, repetido, tarefa atribuída) falha e passa; o `FORCE` está ligado no fim; a migração sobe, desce e sobe.
- [x] T09 Repositório: vincular (com nome e trava), desvincular, achar por conta em qualquer status, vínculo por e-mail que respeita a saída do automático, passos, `externalAssigneeId` no espelho. **Verificação:** testes do repositório falham e passam; a mesma conta é aceita em dois tenants e recusada no mesmo.
- [x] T10 [P] Domínio: `firstStepsFor` e catálogo dos passos. **Verificação:** teste em tabela (permissões × fatos, papel só num projeto, dois papéis, onboarding aberto e terminado, dispensa) falha e passa.
- [x] T11 [P] Domínio: `resolveKeptAssignee` e tipos dos eventos. **Verificação:** teste em tabela (mesma conta, outra conta, sem responsável, conta de outro usuário) falha e passa.
- [x] T12 [P] Integrações: `UserAccountLinker` (Jira e fake) e `IssueTrackerProvider.findUser`. **Verificação:** testes com HTTP simulado (URL só com `read:me`, sem refresh token, `/me` sem `account_id`, 404, inativa, conta que não é de pessoa) falham e passam.
- [x] T13 API: `OAuthStateStore` com propósito e prefixo. **Verificação:** testes do store (propósito gravado, `state` antigo vale como conexão, vencido, reusado) falham e passam; os da conexão continuam verdes sem alteração.
- [x] T14 API: `LinkedAccountsService`, controller e despacho no callback. **Verificação:** testes falham e passam: vincular, trocar, desvincular, outro site, em uso, dois callbacks ao mesmo tempo, cancelado, 409, 424, `state` forjado, de outro propósito e sem cookie, tela de volta em cada caso, usuário desativado no meio, token de CLI → 403, nada pessoal em log ou evento.
- [x] T15 API: `PATCH /users/{id}` recusa a conta (sozinha e junto com `status`); `User` sem o id; desativar solta o vínculo na mesma transação; `Me.consoleUrl`. **Verificação:** `users.test.ts` e `me-tenant-roles.test.ts` atualizados falham e passam.
- [x] T16 API: `FirstStepsService` e rotas. **Verificação:** testes por conjunto de permissões, marcar (400 e 404), dispensar só para si e token de CLI → 403 falham e passam.
- [x] T17 Worker: vínculo por e-mail com nome, saída do automático e savepoint; `external_assignee_id`; responsável mantido. **Verificação:** casos novos de `issue-intake.test.ts` falham e passam, inclusive a corrida pela mesma conta sem perder a tarefa.
- [x] T18 MCP server e plugin: aviso com `Me.consoleUrl`; versão 0.6.1. **Verificação:** teste do `list_issues` falha e passa; `plugin.test.ts`; `pnpm --filter @issue-pilot/mcp-server bundle`; `claude plugin validate ./plugin`.
- [x] T19 Fecho do backend. **Verificação:** testes de domínio, banco, integrações, API, worker e MCP verdes; contagens no Registro.

## Fase C — Frontend

- [x] T20 Mockups: `minha-conta.html`, `inicio.html` (Primeiros passos) e `usuarios-e-papeis.html` sem o diálogo da conta; claro, escuro e estreito; com os textos que a spec não traz (rótulos dos passos, "Marcar como feito", confirmação de desvincular). **PARAR para aprovação do Luigi.** Textos aprovados entram na tabela da spec.
- [x] T21 Menu "Minha conta" e tela `/minha-conta` (Contas vinculadas, avisos da volta, confirmação, cookie do `state`). **Verificação:** testes do menu e dos resultados falham e passam; cenários de tela do RF-029 passam.
- [x] T22 Primeiros passos no Início (marcar, dispensar, "Tudo pronto"; ausente com o assistente aberto). **Verificação:** os 8 cenários do RF-030 passam.
- [x] T23 [P] Usuários e papéis: sem o campo e a ação; coluna só leitura. O e2e "informar a conta do Jira" é substituído pelo da coluna. **Verificação:** cenário "Admin não informa conta de ninguém" e `usuarios.spec.ts` passam.
- [x] T24 e2e das telas: axe nos dois temas, largura estreita, comparação com o mockup. **Verificação:** spec nova do Playwright passa.

## Fase D — Fechamento

- [x] T25 `pnpm lint && pnpm typecheck && pnpm test`. **Verificação:** tudo verde, contagens no Registro.
- [x] T26 `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` completo. **Verificação:** zero falhas.
- [x] T27 Docs: status da spec e o que mudou na execução; notas nas specs 001 e 010; `specs/features/README.md`; `design/README.md`; glossário; armadilhas novas no `AGENTS.md` (regra da P11, `external_assignee_id`, propósito do `state`). **Verificação:** `./scripts/check-placeholders.sh`.
- [x] T28 `roteiro-manual.md`, passo a passo. **Verificação:** cobre vincular, conta de fora do site, trocar, desvincular com e sem e-mail exposto, `/issue-pilot:list` antes e depois, primeiros passos com Developer e PO, desativar usuário vinculado.
- [x] T29 Skill `verificacao`, com o resultado no Registro.
- [x] T30 (usuário) Executar o roteiro manual com o Jira real. **Verificação:** resultado de cada passo no Registro.

## Registro

- 2026-12-14 — Spec aprovada por Luigi (P1 a P9, com a regra geral: todo vínculo é do próprio usuário; o Admin não informa dado de conta).
- 2026-12-14 — Plano aprovado por Luigi, com as seis decisões de margem.
- 2026-12-14 — Tarefas aprovadas por Luigi. A 012 foi commitada (`f1b21fd`); a execução espera o merge dela e o resultado da T01.
- 2026-12-14 — T01 (Luigi, Jira real, com a conta que conectou a integração do tenant): (a) a Atlassian **aceita** a autorização só com `read:me`; (b) a troca do código responde 200 com o escopo `read:me` e **sem** refresh token, e `GET /me` responde 200 com `account_id`, `name` e `account_status: active` (campos: account_id, account_status, name, picture, created_at, last_updated, email, characteristics, extended_profile, locale, nickname, account_type, email_verified); (c) "Testar conexão" do Jira passou logo depois do consentimento. **Falta de (c):** a renovação do token da integração depois de uma hora ainda não foi observada; fica para conferir no próximo uso do ambiente e, de novo, no roteiro manual (T22). O plano A segue; a tarefa fica aberta só por esse item.
- 2026-12-14 — T01 concluída: mais de uma hora depois do consentimento com `read:me`, "Testar conexão" do Jira passou de novo (Luigi), ou seja, a integração do tenant renovou o token com o refresh token que já tinha. O plano A fica confirmado e o plano B (segundo app OAuth) não é necessário.
- 2026-12-15 — Spec reconfirmada por Luigi e P10 a P14 respondidas (P11 diferente da proposta: o responsável é mantido, e o passo que precisa da conta para e avisa).
- 2026-12-15 — Revisão do plano aprovada por Luigi, com as decisões de margem 7 a 10. Tarefas reescritas a partir dela (a T01 continua concluída); esperam aprovação.
- 2026-12-15 — Tarefas aprovadas por Luigi; execução iniciada pela T02, até a parada da T20.
- 2026-12-15 — T02 a T05: ADR-0016, linha Q9 do PRD, contrato (`pnpm contract:check` válido) e modelo de dados. Antes do Zod, 25 testes de contratos falhavam: a paridade de `User` e de tudo o que o embute (autor do feedback, quem pediu o override, responsável da tarefa) e o texto do aviso da spec 010. Depois: **319 de 319**. Como `User` é embutido nessas respostas, a troca do id pelo booleano também tira o id da conta de lá.
- 2026-12-15 — T06 e T07: `RF-029` (13 cenários) e `RF-030` (8), com `steps/contas.steps.ts`; saiu "Admin informa a conta do Jira" do RF-003. Executados contra o código anterior (com os schemas Zod antigos, para os apps compilarem): **20 de 21 falham** pelo motivo esperado (404 em `/me/linked-accounts/jira/link`; tela `/minha-conta` e região "Primeiros passos" ausentes; aviso antigo no CLI). O que passa é "Tenant Admin durante o onboarding": ele confere a ausência da lista, que hoje já não existe.
- 2026-12-15 — T08: migração `0020_linked_accounts` e `down`. O teste cria um banco descartável, aplica da 0000 à 0019, grava dados antigos (desativado com conta, conta repetida, a mesma conta em dois tenants, tarefas atribuídas) e aplica a 0020. Com as linhas `NO FORCE` retiradas, **3 de 3 falham** ("could not create unique index": o `UPDATE` não alterou nada); com a migração correta, **3 de 3 passam**, incluindo descer e subir de novo. No banco local: antes, 411 vínculos, 24 de desativados, 0 repetidos, 267 tarefas com responsável vinculado; depois, 387 vínculos, 0 de desativados, 267 tarefas com `external_assignee_id`.
- 2026-12-15 — T09: repositório (`setTrackerAccount`, `clearTrackerAccount`, `linkTrackerAccount` com nome, `acknowledgeFirstStep`, `dismissFirstSteps`). Os 7 testes novos falhavam (funções ausentes, nome não gravado) e passam; pacote `db`: **391 de 391**.
- 2026-12-15 — T10 e T11: `firstStepsFor` e `resolveKeptAssignee`. 16 casos novos falhavam (funções ausentes) e passam; domínio: **409 de 409**.
- 2026-12-15 — T12: `JiraAccountLinker` (mesma troca de token da conexão, extraída para funções comuns em `jira-auth.ts`) e `findUser`. Os 13 casos novos falhavam (classe e método ausentes) e passam; os de `jira-auth.test.ts` continuam verdes sem alteração.
- 2026-12-15 — T13 a T16: 31 testes da API falhavam antes (rotas 404, `state` sem propósito, `User` e `Me` fora do contrato novo) e passam: `linked-accounts`, `first-steps`, `users`, `me-tenant-roles`, `integrations-infra` e `catalog-parity`, mais `integrations.test.ts` sem alteração (130 de 130). `LinkedAccountsService` ficou no módulo `integrations`; o vínculo é solto dentro de `UserService.update`, sem gancho, porque é do próprio módulo `identity`.
- 2026-12-15 — T17: 4 casos novos em `issue-intake.test.ts`. Dois falhavam antes (nome da conta não gravado; responsável apagado na leitura seguinte ao desvínculo) e passam. Os outros dois já passavam: "não é vinculado de novo pelo e-mail" (a regra entrou no repositório, na T09) e a corrida pela mesma conta. Desvio do plano: **sem savepoint**. A entrada já refaz a transação inteira em violação de unicidade, e na segunda passada acha o dono da conta; o teste da corrida prova isso.
- 2026-12-15 — T18: 3 testes do MCP server falhavam (texto do aviso e versão) e passam: 223 passam, 2 pulados (os mesmos de antes, de outros sistemas operacionais). Bundle gerado; `claude plugin validate ./plugin` passa, com um aviso sobre a linha de instalação no README do plugin, que não é desta feature.
- 2026-12-15 — T19: `pnpm test` completo, com o worker do compose parado: 19 de 19 tarefas do Turborepo verdes.
- 2026-12-15 — T20 (espera aprovação): `design/telas/minha-conta.html` (12 estados), `design/telas/inicio.html` (8 estados) e `usuarios-e-papeis.html` sem a ação e o diálogo da conta, com a coluna só leitura. Conferidos em claro e escuro, a 1200 e 390 px (84 fotos): nenhum achado do axe nem rolagem horizontal. Textos fora da spec estão com o selo "proposto".
- 2026-12-15 — Mockups e textos da T20 aprovados por Luigi. Os textos entraram na tabela da spec e, com o teste antes (2 falharam), em `LINKED_ACCOUNT_MESSAGES` e `FIRST_STEPS_MESSAGES`; contratos: 319 de 319.
- 2026-12-15 — T21 a T24: antes do código, 10 testes do menu falhavam (item ausente) e `account-options.test.ts` não carregava (módulo ausente); depois, web 57 de 57. `RF-029`, `RF-030`, `minha-conta.spec.ts` (novo, 7 testes) e `usuarios.spec.ts`: **39 de 39**. O e2e "informar a conta do Jira" foi substituído pelo da coluna só leitura. Sem violação séria do axe nos dois temas e sem rolagem horizontal a 375 px; telas comparadas com os mockups. A gravação do cookie do `state` virou `apps/web/lib/oauth-binding.ts`, usada também por Integrações.
- 2026-12-15 — T25: `pnpm lint`, `pnpm typecheck` (18 de 18), `pnpm contract:check` e `pnpm test` (19 de 19) verdes: api 766, db 391, domínio 409, contracts 319, mcp-server 223 (2 pulados, os mesmos de antes), integrations 191, worker 164, ai 130, rules 68, web 57, knowledge 49, config 31.
- 2026-12-15 — T26: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`, com o worker do compose parado: **297 passaram, 0 falharam, 0 pulados**.
- 2026-12-15 — T27 e T28: status e "O que mudou na execução" na spec; notas nas specs 001 e 010; README das features, design, glossário e 7 armadilhas no `AGENTS.md`; `roteiro-manual.md`.
- 2026-12-15 — T29 (skill `verificacao`):
  - **Comandos:** todos verdes (T25 e T26). Nenhum teste desativado; o cenário e os testes de "Admin informa a conta do Jira" foram substituídos, porque a regra mudou na spec.
  - **Spec:** os 21 cenários têm teste de aceite e passam. O login na Atlassian é o do fake; o real fica para a T30.
  - **Contrato:** paridade Zod × OpenAPI e textos × tabelas da spec conferidos por teste; migração `0020` com `down` e teste de correção de dados.
  - **Interface:** telas comparadas com os mockups, a 1200 e 375 px, sem violação séria do axe nos dois temas.
  - **Higiene:** nenhuma variável nova, segredo ou `console.log`; um teste confere que conta, nome, `code` e `state` não vão para o log.
  - **Em aberto:** T30 (roteiro manual).
- 2026-12-16 — T30 (roteiro manual com o Jira real, feito por Luigi): todos os passos dos blocos 0 a 7 feitos e aprovados, inclusive o bloco 3 (conta de fora do site). Na primeira tentativa do bloco 2, a Atlassian recusou a conta de dev ("You don't have access to this app. This application is in development…"): o app OAuth estava em desenvolvimento e só aceitava o dono. Resolvido com *Distribution status* = **Sharing** no developer console, sem mudança de código; o passo entrou no roteiro (0.7) e virou armadilha no `AGENTS.md`.
- 2026-12-16 — Revisão independente da branch: nenhum bloqueio. Achados 1 e 2 corrigidos, com os textos aprovados por Luigi antes na tabela da spec ("revisão de 2026-12-16"): a falha ao carregar Minha conta aparece na própria tela (`loadLinkedAccounts`), e não na página de erro do Next; marcar um passo ou dispensar a lista que falham mostram o aviso dentro do bloco Primeiros passos. A parte do achado 2 sobre o diálogo de desvincular não mudou: fechar o diálogo e mostrar o aviso na tela é o estado `erro-desvincular` do mockup aprovado. Testes antes do código: textos × spec (2 falharam), `account-options.test.ts` (1 falhou) e o e2e novo das falhas dos passos (falhou sem o conserto). Depois: `pnpm lint`, `pnpm typecheck`, contracts 319, web 58, e RF-029, RF-030 e `minha-conta.spec.ts`: 29 de 29.
