# Tarefas — Feature 016

> Escritas a partir de `plan.md` (aprovado em 2026-12-14). Cada tarefa tem o teste primeiro e uma verificação concreta. `[P]` = pode rodar em paralelo com a anterior. Mudou o contrato? O arquivo vem antes do código.

**Pré-condição:** a 012 commitada e mergeada; branch `feat/016-conta-jira-primeiros-passos` a partir da main atualizada.

## Fase 0 — Conferência com a Atlassian (antes de qualquer código)

- [x] T01 (usuário, com passo a passo) Adicionar a "User Identity API" com `read:me` ao app OAuth e conferir, com o Jira real: (a) a autorização aceita só o escopo `read:me`; (b) `GET /me` devolve `account_id` e `name`; (c) depois desse consentimento, a integração do tenant conectada pela mesma conta continua funcionando ("Testar conexão" e renovação do token). **Verificação:** os três resultados anotados no Registro. Se (a) ou (c) falhar, **parar**: plano B (segundo app OAuth) volta para aprovação.

## Fase A — Contrato e testes de aceite falhando

- [ ] T02 ADR-0016 (contas externas vinculadas pelo próprio usuário; substitui a Q9 da 001). **Verificação:** `./scripts/check-placeholders.sh` sem pendência no arquivo.
- [ ] T03 `contracts/openapi.yaml` e `contracts/modelo-de-dados.md`: rotas `/me/linked-accounts*` e `/me/first-steps*`, schemas novos, `PATCH /users/{id}` sem a conta, `User.issueTrackerAccountLinked`, `Me.consoleUrl`, descrição do callback. **Verificação:** `pnpm contract:check`.
- [ ] T04 Zod em `packages/contracts` (`linked-accounts.ts`, `first-steps.ts`, `identity.ts`), catálogo de textos e teste de paridade e de textos contra a tabela da spec. **Verificação:** os testes novos falham por schema ausente, depois passam; `pnpm --filter @issue-pilot/contracts test`.
- [ ] T05 `tests/acceptance/RF-029-contas-vinculadas.feature` (11 cenários) e `RF-030-primeiros-passos.feature` (7), com os steps. Substituir o cenário "Admin informa a conta do Jira" do RF-002. **Verificação:** os 18 falham pelo motivo esperado (rota 404 ou tela ausente), anotado no Registro.

## Fase B — Backend

- [ ] T06 Migração `0020_linked_accounts` e `down`: contar antes os vínculos repetidos por tenant e registrar; três colunas; índice único parcial. Schema e repositório (`linkTrackerAccount` com nome, `unlinkTrackerAccount`, `findUserByTrackerAccount`, leitura e gravação dos primeiros passos). **Verificação:** testes do repositório falham e passam; migração sobe, desce e sobe; teste de isolamento (mesma conta em dois tenants permitida, no mesmo tenant recusada).
- [ ] T07 [P] Domínio: `firstStepsFor` e catálogo dos passos; eventos novos. **Verificação:** teste em tabela (permissões × fatos) falha e passa.
- [ ] T08 [P] Integrações: porta `UserAccountLinker`, adapter Jira (`read:me`, troca sem refresh token, `GET /me`, token descartado), `IssueTrackerProvider.findUser`, fake com os cenários. **Verificação:** testes do adapter com HTTP simulado falham e passam; nenhum token em log.
- [ ] T09 API: `OAuthStateStore` com `purpose`; `LinkedAccountsService` (start, conclusão, desvincular, troca) e controller; despacho no callback das integrações; redirecionamento a `/minha-conta?resultado=`. **Verificação:** testes da API (feliz, outro site, conta em uso, cancelado, sem Jira, state de outro propósito, de outro usuário, sem cookie, reusado, concorrência) falham e passam.
- [ ] T10 API: `PATCH /users/{id}` recusa a conta (400); `User` sem o id; gancho de desativação solta o vínculo com o evento. **Verificação:** `users.test.ts` atualizado falha e passa.
- [ ] T11 API: `FirstStepsService` e rotas (`GET`, dispensar, marcar passo). **Verificação:** testes por conjunto de permissões falham e passam.
- [ ] T12 [P] Worker: vínculo automático grava o nome e não vincula conta já de outro usuário. **Verificação:** `issue-intake.test.ts` com os dois casos novos.
- [ ] T13 MCP server e plugin: texto `accountNotLinked` com `Me.consoleUrl`; versão 0.6.1. **Verificação:** teste da ferramenta `list_issues` falha e passa; `plugin.test.ts`; `claude plugin validate ./plugin`.
- [ ] T14 `pnpm lint && pnpm typecheck && pnpm test`. **Verificação:** tudo verde, contagens no Registro.

## Fase C — Frontend

- [ ] T15 Mockups `design/telas/minha-conta.html` e o bloco Primeiros passos no Início (claro, escuro, estreito), com os textos da tabela. **Parar para aprovação do Luigi.**
- [ ] T16 Menu "Minha conta" e tela `/minha-conta` (Contas vinculadas, avisos da volta, diálogo de desvincular). **Verificação:** testes do menu e das opções falham e passam; cenários do RF-029 passam.
- [ ] T17 Bloco Primeiros passos no Início (lista, marcar, dispensar; não aparece com o assistente de onboarding). **Verificação:** cenários do RF-030 passam.
- [ ] T18 [P] Usuários e papéis: sem o campo e sem a ação; coluna só leitura. **Verificação:** cenário "Admin não informa conta de ninguém" passa; e2e antigos da tela ajustados.
- [ ] T19 e2e das duas telas: axe nos dois temas, largura estreita, comparação com o mockup. **Verificação:** spec nova do Playwright passa.

## Fase D — Fechamento

- [ ] T20 `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` completo. **Verificação:** zero falhas.
- [ ] T21 Docs: status da spec e "O que mudou na execução"; specs 001 e 010 com a nota da mudança (Q9 e texto do aviso); `specs/features/README.md`; `design/README.md`; armadilhas novas no `AGENTS.md`.
- [ ] T22 `roteiro-manual.md` (usuário): vincular com a conta real, conta de fora do site, trocar, desvincular, `/issue-pilot:list` antes e depois, primeiros passos com Developer e PO, desativar um usuário vinculado.
- [ ] T23 Skill `verificacao` e resultado no Registro; sugerir a revisão independente (P4e).

## Registro

- 2026-12-14 — Spec aprovada por Luigi (P1 a P9, com a regra geral: todo vínculo é do próprio usuário; o Admin não informa dado de conta).
- 2026-12-14 — Plano aprovado por Luigi, com as seis decisões de margem.
- 2026-12-14 — Tarefas aprovadas por Luigi. A 012 foi commitada (`f1b21fd`); a execução espera o merge dela e o resultado da T01.
- 2026-12-14 — T01 (Luigi, Jira real, com a conta que conectou a integração do tenant): (a) a Atlassian **aceita** a autorização só com `read:me`; (b) a troca do código responde 200 com o escopo `read:me` e **sem** refresh token, e `GET /me` responde 200 com `account_id`, `name` e `account_status: active` (campos: account_id, account_status, name, picture, created_at, last_updated, email, characteristics, extended_profile, locale, nickname, account_type, email_verified); (c) "Testar conexão" do Jira passou logo depois do consentimento. **Falta de (c):** a renovação do token da integração depois de uma hora ainda não foi observada; fica para conferir no próximo uso do ambiente e, de novo, no roteiro manual (T22). O plano A segue; a tarefa fica aberta só por esse item.
- 2026-12-14 — T01 concluída: mais de uma hora depois do consentimento com `read:me`, "Testar conexão" do Jira passou de novo (Luigi), ou seja, a integração do tenant renovou o token com o refresh token que já tinha. O plano A fica confirmado e o plano B (segundo app OAuth) não é necessário.

