# Plano técnico — Feature 016

> Escrito a partir de `spec.md` (aprovada em 2026-12-14). Revisado por Luigi antes das tarefas.

## Resumo da abordagem

O usuário inicia o vínculo em Minha conta; a API emite um `state` de uso único (o mesmo `OAuthStateStore` das integrações, agora com um propósito) e devolve a URL de autorização da Atlassian com o escopo `read:me`. A volta chega na **mesma rota de callback que já existe** (`GET /integrations/jira/oauth/callback`), que passa a decidir pelo propósito gravado no `state`: conexão do tenant (como hoje) ou vínculo do usuário. No vínculo, a API troca o código por um token, lê `GET https://api.atlassian.com/me`, descarta o token, confere com o token da integração do tenant que a conta existe e está ativa no site conectado, e grava o id e o nome no usuário. Os primeiros passos são uma função pura do domínio, alimentada pelas permissões efetivas e por quatro fatos do usuário.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Banco (migração `0020_linked_accounts`) | `users`: `issue_tracker_account_name` (texto, nulo), `first_steps_dismissed_at` (timestamptz, nulo), `first_steps_acknowledged` (text[], padrão vazio). Índice **único** parcial em (`tenant_id`, `issue_tracker_account_id`) no lugar do índice comum. Antes de criar o único, a migração solta os vínculos repetidos (mantém o mais antigo); ver Riscos. `down` correspondente. | `packages/db/migrations/0020_*.sql`, `down/`, `schema/identity.ts`, `repositories/identity.ts` |
| Contrato (OpenAPI + Zod) | Novas: `GET /me/linked-accounts`, `POST /me/linked-accounts/{provider}/link`, `DELETE /me/linked-accounts/{provider}`, `GET /me/first-steps`, `POST /me/first-steps/dismiss`, `POST /me/first-steps/{step}/acknowledge`. Schemas `LinkedAccount`, `LinkedAccountProvider` (`jira`), `AccountLinkStart`, `FirstSteps`, `FirstStep`. `PATCH /users/{id}` perde `issueTrackerAccountId` (400 se vier). `User` troca `issueTrackerAccountId` por `issueTrackerAccountLinked` (booleano): o Admin não vê mais o id. `Me` ganha `consoleUrl`. Descrição do callback das integrações atualizada (dois propósitos). | `contracts/openapi.yaml`, `packages/contracts/src/{identity,linked-accounts,first-steps}.ts`, `contracts/modelo-de-dados.md` |
| Domínio | `firstStepsFor(permissions, facts)` (pura): quais passos, em que ordem, feitos ou não, e se a lista aparece. Catálogo dos passos (id, permissão que o habilita, se é informativo). Eventos `user.issue_tracker_account_linked` (ator `user` ou `system`) e `user.issue_tracker_account_unlinked` (`reason`: `self`, `replaced`, `user_deactivated`). | `packages/domain/src/identity/first-steps.ts`, `events/` |
| Integrações (adapters) | Porta `UserAccountLinker` (`authorizationUrl(state)`, `identify(code)` → id e nome). Adapter Jira: escopo só `read:me`, troca de código **sem** exigir refresh token, `GET /me`, nada guardado. `IssueTrackerProvider.findUser(accountId)` → `GET /rest/api/3/user` com o token da integração (o escopo `read:jira-user` já é pedido). Fake com os cenários `fake-link-ok.<conta>`, `fake-link-other-site`, e o usuário inexistente no site. | `packages/integrations/src/{identity,jira,fake}` |
| Backend (API) | `LinkedAccountsService` e controller no módulo `identity`; `OAuthStateStore` ganha `purpose` (`connection` ou `account_link`); `IntegrationConnectionService.callback` despacha pelo propósito e redireciona a `/minha-conta?resultado=…`. Gancho `onUserDeactivated` solta o vínculo. `FirstStepsService` (fatos: conta vinculada, token de CLI ativo, passos marcados, dispensa, Jira conectado). `UsersService.update` deixa de tratar a conta; `user.issue_tracker_account_updated` deixa de ser emitido. | `apps/api/src/modules/identity/*`, `modules/integrations/{integration-connection.service,oauth-state.store}.ts` |
| Worker | O vínculo automático por e-mail (`resolveAssignee`) grava também o nome da conta e respeita o índice único (conta já de outro usuário: não vincula). | `apps/worker/src/workflow/issue-intake.ts` |
| MCP server / plugin | Texto `accountNotLinked` novo, com o endereço vindo de `Me.consoleUrl`. Versão do plugin 0.6.1. | `packages/contracts/src/issues.ts`, `apps/mcp-server/src/tools/issues.ts`, `version.ts`, `plugin.json` |
| Frontend | Tela `/minha-conta` (item de menu para todos), com a seção Contas vinculadas e os avisos da volta (`?resultado=`); bloco Primeiros passos no Início (acima da saudação ou da Saúde; não aparece com o assistente de onboarding aberto); Usuários e papéis sem o campo e sem a ação, coluna só leitura. Mockups antes (P6). | `apps/web/app/(console)/minha-conta/*`, `inicio/first-steps.tsx`, `page.tsx`, `usuarios/*`, `lib/menu.ts`, `design/telas/` |
| Infra / configuração | Nenhuma variável nova (reaproveita `JIRA_OAUTH_*` e a mesma URL de volta). **Passo manual no painel da Atlassian:** adicionar a "User Identity API" ao app, com o escopo `read:me`. | roteiro manual |

## Dependências novas

- Nenhuma.

## Estratégia de testes

- **Aceite / e2e:** `RF-029-contas-vinculadas.feature` (vincular, outro site, conta em uso, cancelar, Jira não conectado, trocar, desvincular, Admin não edita, desativar solta, volta forjada, aviso do CLI) e `RF-030-primeiros-passos.feature` (Developer, Tech Lead, PO, passo feito, dispensar, Admin em onboarding, dois papéis). e2e da tela com axe nos dois temas e largura estreita. O cenário "Admin informa a conta do Jira" (RF-002) é **substituído**, não desativado: a regra mudou na spec.
- **Integração (API):** start e callback com o fake (state de outro propósito, de outro usuário, sem cookie, reusado); unicidade sob concorrência (dois usuários, a mesma conta); desativação; `PATCH /users` com a conta → 400; first-steps por conjunto de permissões. Banco: isolamento entre tenants do índice único (a mesma conta em dois tenants é permitida), migração sobe, desce e sobe.
- **Unitários:** `firstStepsFor` (tabela de permissões × fatos); adapter Jira com HTTP simulado (sem refresh token, `/me` sem `account_id`, conta inativa); paridade Zod × OpenAPI e textos contra a tabela da spec.

## Riscos e decisões

- **ADR-0016 (novo): contas externas são vinculadas pelo próprio usuário.** Substitui a Q9 da 001. Registra a regra geral, a prova de posse pelo login no fornecedor, o token não guardado e a rota de volta única com propósito no `state`.
- **Um só consentimento por conta e app na Atlassian.** A documentação diz "Only one grant exists per app for a given Atlassian account". Quem conectou a integração do tenant e depois vincula a própria conta pedindo só `read:me` pode ter o consentimento da integração alterado. **Primeira tarefa da execução:** conferir isso com o Jira real (você, em 5 minutos, com passo a passo). Se alterar, o plano B é um segundo app OAuth só para identidade (`JIRA_IDENTITY_OAUTH_CLIENT_ID`/`SECRET`, duas variáveis novas), sem mudar o resto.
- **Pedido só com `read:me`.** A documentação não confirma que a autorização aceita só esse escopo; a mesma conferência cobre. Por isso a volta usa a rota que já está cadastrada: a documentação fala em uma Callback URL por app.
- **Migração e dados repetidos.** O banco local tem centenas de tenants de teste; pode haver a mesma conta em dois usuários do mesmo tenant. A migração solta os repetidos antes do índice único. É uma mudança de dado: em produção ainda não há dados, e localmente só afeta testes. Antes de rodar, conto quantas linhas seriam afetadas e registro.
- **Admin não vê mais o id da conta** (`issueTrackerAccountLinked`): decorre da regra geral e reduz dado pessoal exposto. O nome da conta aparece só para o próprio usuário.
- **Nome da conta guardado** (`issue_tracker_account_name`): evita ler o Jira a cada abertura da tela. É dado pessoal: nunca vai para evento nem log.
- **Decisões de margem (para sua aprovação junto com o plano):**
  1. a volta do vínculo reutiliza a rota de callback das integrações, em vez da rota própria listada na spec;
  2. passo informativo é marcado pelo usuário ("Marcar como feito") e guardado em `first_steps_acknowledged`;
  3. os primeiros passos aparecem também para quem tem a Saúde da configuração no Início (Tech Lead), acima dela;
  4. trocar de conta é vincular de novo: a nova substitui a antiga numa transação, com os dois eventos;
  5. sem o Jira conectado, o passo "Vincular a conta do Jira" aparece pendente com o texto "O Jira ainda não está conectado…";
  6. plugin vai a 0.6.1 só pelo texto do aviso.
- **Ordem:** a execução começa depois que a 012 estiver commitada e mergeada (P2), num branch `feat/016-conta-jira-primeiros-passos` a partir da main atualizada. Os três arquivos desta feature estão hoje na árvore da 012, sem commit.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (SDK e HTTP do fornecedor só em `packages/integrations`; domínio puro; dados por `packages/db` com RLS)
- [x] Contrato atualizado antes do código
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; nenhuma variável nova (duas, só no plano B)
