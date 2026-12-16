# Plano técnico — Feature 016

> Escrito a partir de `spec.md`. Primeira versão aprovada por Luigi em 2026-12-14. **Revisão de 2026-12-15**, depois da conferência contra o código e das respostas P10 a P14: aprovada por Luigi em 2026-12-15.

## Resumo da abordagem

O usuário inicia o vínculo em Minha conta; a API emite um `state` de uso único (o `OAuthStateStore` das integrações, agora com um propósito) e devolve a URL de autorização da Atlassian com o escopo `read:me`. A volta chega na rota de callback que já existe, que decide pelo propósito gravado no `state`: conexão do tenant (como hoje) ou vínculo do usuário. No vínculo, a API troca o código por um token, lê `GET https://api.atlassian.com/me`, descarta o token, confere com o token da integração do tenant que a conta existe e está ativa no site conectado, e grava o id e o nome no usuário. Os primeiros passos são uma função pura do domínio, alimentada pelas permissões efetivas e por fatos do usuário. A entrada de tarefas (worker) passa a guardar a conta do responsável lida no Jira, para não apagar o responsável de quem está sem vínculo.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml` (e o Zod correspondente)

1. `GET /me/linked-accounts` (`listLinkedAccounts`): `{ data: LinkedAccount[] }`, um item por fornecedor.
2. `POST /me/linked-accounts/{provider}/link` (`startAccountLink`): 200 com `AccountLinkStart` (`authorizeUrl`, `stateBinding`); 409 sem o Jira conectado (texto da spec); 424 com a integração em erro (texto da P14).
3. `DELETE /me/linked-accounts/{provider}` (`unlinkAccount`): 204; sem conta vinculada também 204, sem evento.
4. `GET /me/first-steps` (`getFirstSteps`): `FirstSteps`.
5. `POST /me/first-steps/dismiss` (`dismissFirstSteps`): 204.
6. `POST /me/first-steps/{step}/acknowledge` (`acknowledgeFirstStep`): 200 com `FirstSteps`; 400 em passo que não é informativo; 404 em passo que não cabe ao usuário.
7. As seis rotas só aceitam a sessão do console (token de CLI → 403) e nenhuma exige permissão: cada um só alcança o próprio usuário.
8. Schemas novos: `LinkedAccountProvider` (`jira`), `LinkedAccount` (`provider`, `linked`, `accountName` nulo, `available`), `AccountLinkStart`, `FirstStepId`, `FirstStep` (`id`, `done`, `informative`), `FirstSteps` (`visible`, `steps`).
9. `PATCH /users/{userId}`: perde `issueTrackerAccountId`, ganha `additionalProperties: false` e a resposta 400 (que falta no contrato). Descrição: desativar também solta a conta vinculada.
10. `User`: `issueTrackerAccountId` sai, entra `issueTrackerAccountLinked` (booleano, obrigatório).
11. `Me`: ganha `consoleUrl` (o `APP_URL`), para o MCP server montar o aviso.
12. `GET /integrations/{provider}/oauth/callback`: descrição com os dois propósitos; no vínculo, redireciona a `<APP_URL>/minha-conta?resultado=` com `vinculada`, `cancelado`, `outro_site`, `em_uso` ou `erro`.

### `contracts/modelo-de-dados.md`

1. `users.issue_tracker_account_id`: vinculado pelo próprio usuário ou pelo e-mail (sai "informado pelo Admin"); índice comum vira **único parcial** em `(tenant_id, issue_tracker_account_id)` onde não é nulo.
2. `users.issue_tracker_account_name` (text, nulo).
3. `users.issue_tracker_auto_link_disabled_at` (timestamptz, nulo): P10.
4. `users.first_steps_dismissed_at` (timestamptz, nulo) e `users.first_steps_acknowledged` (text[], padrão vazio).
5. `issues.external_assignee_id` (text, nulo): conta do responsável na última leitura do tracker (P11).
6. `domain_events.event_type`: `user.issue_tracker_account_linked` (ator `user` ou `system`) e `user.issue_tracker_account_unlinked` (`reason`: `self`, `replaced`, `user_deactivated`); `user.issue_tracker_account_updated` deixa de ser emitido e continua no histórico. Payload só com `userId`, `provider` e `reason`: nunca a conta nem o nome.

Nenhuma tabela nova: as duas alteradas já têm `tenant_id`, RLS com `nullif(current_setting('app.tenant_id', true), '')::uuid` e teste de isolamento. O teste novo é o do índice único (a mesma conta em dois tenants é permitida; no mesmo tenant, não).

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contratos (Zod) | Schemas e textos acima; `accountNotLinked` vira função do endereço do console; `PATCH /users` com objeto estrito (hoje um campo desconhecido junto com `status` seria ignorado) | `packages/contracts/src/{identity,linked-accounts,first-steps,issues}.ts` |
| Domínio | `firstStepsFor(permissions, facts)`: passos, ordem, feitos e se a lista aparece. `resolveKeptAssignee`: sem usuário vinculado, mantém o responsável quando a conta no tracker é a mesma da última leitura. Tipos dos eventos | `packages/domain/src/identity/first-steps.ts`, `workflow/intake.ts`, `events/` |
| Banco (migração `0020_linked_accounts` e `down`) | Colunas e índice acima; correção de dados (ver abaixo). Repositório: vincular (com a linha do usuário travada), desvincular, achar por conta em **qualquer** status, passos | `packages/db/migrations/`, `schema/{identity,issues}.ts`, `repositories/{identity,issues}.ts` |
| Integrações | Porta `UserAccountLinker` (`authorizationUrl(state)`, `identify(code)` → id e nome). Adapter Jira: só `read:me`, troca do código sem exigir refresh token (o `token()` atual exige), `GET /me`, token descartado. `IssueTrackerProvider.findUser(accountId)` → `GET /rest/api/3/user` com o token da integração (`read:jira-user` já é pedido); nulo se não existe, está inativa ou não é conta de pessoa (`accountType` diferente de `atlassian`). Fake: códigos `fake-link-ok.<conta>`, `fake-link-other-site`, `fake-link-error` | `packages/integrations/src/{auth,jira,fake,issue-tracker,factory}` |
| API | `LinkedAccountsService` e controller no módulo **`integrations`** (usam o `state`, as credenciais e os adapters; no `identity` criariam um ciclo). `OAuthStateStore` com `purpose`; `state` sem propósito vale como conexão. O callback despacha pelo propósito. `FirstStepsService` e controller no módulo `identity`. `UserService.update` deixa de tratar a conta e, ao desativar, solta o vínculo na mesma transação | `apps/api/src/modules/{integrations,identity}/*` |
| Worker | `resolveAssignee`: não vincula quem saiu do vínculo automático nem conta já ligada a outro usuário (ativo ou não); grava o nome e completa o nome que falta em vínculo antigo. A entrada grava `external_assignee_id` e mantém o responsável (P11). O vínculo roda num savepoint: a corrida com o console não derruba a entrada da tarefa | `apps/worker/src/workflow/issue-intake.ts` |
| MCP server / plugin | Aviso do `list_issues` com `Me.consoleUrl`; versão 0.6.1 | `apps/mcp-server/src/{tools/issues,version}.ts`, `plugin/.claude-plugin/plugin.json` |
| Web | Tela `/minha-conta` (menu para todos) com Contas vinculadas e os avisos de `?resultado=`; server action que grava o cookie `ip_oauth_binding` como a de Integrações; bloco Primeiros passos no Início, acima da saudação ou da Saúde; Usuários e papéis sem o campo e a ação, coluna só leitura | `apps/web/app/(console)/{minha-conta,inicio,usuarios}/*`, `page.tsx`, `lib/menu.ts` |
| Design | `minha-conta.html`, `inicio.html` (bloco) e `usuarios-e-papeis.html` sem o diálogo da conta: mockups antes do código (P6) | `design/telas/`, `design/README.md` |
| Infra / configuração | Nenhuma variável nova. O escopo `read:me` já foi adicionado ao app da Atlassian (T01) | — |

### Detalhes que mudam o comportamento

- **Migração × RLS forçado.** `users` e `issues` têm `FORCE ROW LEVEL SECURITY`: sem desligá-lo, o `UPDATE` da migração não alteraria nenhuma linha, sem erro. A `0020` usa o padrão da `0013_config_health` (desliga, corrige, religa, na mesma transação). Correção de dados, nesta ordem: (a) `issues.external_assignee_id` recebe a conta do responsável atual, quando ele tem uma; (b) solta a conta de usuários desativados; (c) solta repetidos no mesmo tenant, mantendo o mais antigo; (d) cria o índice único. No banco local, em 2026-12-15: 410 vínculos, 0 repetidos, 24 de usuários desativados. O `down` devolve o índice comum e tira as colunas; as contas soltas não voltam.
- **Manter o responsável (P11).** Hoje `updateMirror` grava o resultado de `resolveAssignee` a cada leitura, e sem vínculo ele vira nulo. Com `external_assignee_id`: conta com usuário vinculado → esse usuário; sem usuário e conta igual à da última leitura → fica quem estava; conta diferente ou tarefa sem responsável no Jira → o resultado normal (nulo).
- **Volta com o `state` vencido ou forjado.** Sem o conteúdo do `state` não dá para saber o propósito, e a resposta atual leva a `/integracoes`, tela que o Developer não acessa. O `state` do vínculo ganha um prefixo fixo, usado **só** para escolher entre as duas telas de volta; a autorização continua vindo do conteúdo no Redis e do cookie. Sem `state` nenhum, vale `/integracoes`, como hoje.
- **Quem pode concluir.** No callback do vínculo, o tenant e o usuário que iniciou precisam continuar ativos; não se exige `integrations.manage`. Um `state` de vínculo nunca conecta a integração, e vice-versa.
- **Corrida pela mesma conta.** O índice único decide; a violação vira `em_uso`.

## Dependências novas

- Nenhuma.

## Pendências herdadas de outras features

| Feature | O que deixou | Como é atendida |
|---|---|---|
| 001 | Q9 (Admin informa a conta), campo e ação em Usuários e papéis, cenário "Admin informa a conta do Jira" no RF-003 | ADR-0016 substitui a Q9 (também em `product.md`, linha Q9, e no modelo de dados). O cenário do RF-003, o teste da API e o e2e "informar a conta do Jira" são **substituídos** pelos do RF-029: a regra mudou na spec, nenhum teste é pulado |
| 002 | `OAuthStateStore`, cookie `ip_oauth_binding`, rota de callback | Reaproveitados; testes da conexão continuam iguais |
| 007 | `@ConsoleSessionOnly()`, `Me` guardado por 1 minuto no MCP server | Rotas novas só no console; o aviso depende do `sync.status` da API, não do `Me` guardado |
| 008 | Início com Saúde e assistente de onboarding | Primeiros passos não aparecem com o assistente aberto; o título do bloco é `h2`, para não somar outro `h1` |
| 010 | Vínculo por e-mail, aviso do `list`, teste que compara o texto com a tabela da spec 010 | A linha da tabela da spec 010 muda **antes** do código; vínculo por e-mail ajustado (P10) |
| 012 | Nada para esta feature; decisões e telas sem conflito | — |
| 013 (não iniciada) | Nada registrado para esta | Passo futuro que aja pelo usuário no Jira segue a regra da P11, registrada no ADR-0016 e no `AGENTS.md` |

## Estratégia de testes

### Cenários da spec

| Cenário | Aceite | Outros |
|---|---|---|
| Developer vincula a conta | RF-029 | API: start e callback; adapter com HTTP simulado |
| Conta de outro site | RF-029 | API; adapter: 404, inativa, conta que não é de pessoa |
| Conta já vinculada a outra pessoa | RF-029 | API: dois callbacks ao mesmo tempo, só um grava; banco: índice único |
| Usuário cancela na Atlassian | RF-029 | API: `access_denied` consome o `state` |
| Jira não conectado | RF-029 | API: 409 no start |
| Trocar a conta | RF-029 | API: os dois eventos na mesma transação; nome atualizado |
| Desvincular | RF-029 | API: segunda chamada sem evento |
| Desvincular mantém o responsável | RF-029 | Domínio: tabela de `resolveKeptAssignee`; worker: mesma conta, conta diferente, sem responsável, conta vinculada por outro usuário |
| Quem desvincula não é vinculado de novo pelo e-mail | RF-029 | Worker: com e sem a saída do vínculo automático |
| Admin não informa conta de ninguém | RF-029 | API: 400 com a conta sozinha e junto com `status`; `User` sem o id |
| Desativar solta os vínculos | RF-029 | API: vínculo e tokens de CLI na mesma transação |
| Volta forjada | RF-029 | API: `state` forjado, vencido, reusado, sem cookie, de outro propósito; tela de volta certa em cada caso |
| Aviso do CLI aponta para a tela | RF-029 | MCP server: texto com `consoleUrl`; contracts: texto × tabela da spec |
| Developer, Tech Lead, PO, mais de um papel (4) | RF-030 | Domínio: `firstStepsFor` em tabela (permissões × fatos), com papel só num projeto |
| Passo feito fica marcado | RF-030 | API: fatos (conta, token de CLI ativo, passo marcado) |
| Dispensar | RF-030 | API: vale só para o próprio usuário |
| Tenant Admin durante e depois do onboarding (2) | RF-030 | Domínio e API |

Total: 13 cenários em `RF-029-contas-vinculadas.feature` e 8 em `RF-030-primeiros-passos.feature`.

### Demais testes

- **Banco (Postgres real):** a `0020` sobe, desce e sobe; a correção de dados é testada com linhas de usuário desativado, repetidas e com tarefa atribuída (é o teste que pega o RLS forçado); isolamento do índice entre tenants.
- **Contratos:** paridade Zod × OpenAPI e textos contra a tabela da spec 016.
- **Segurança:** token de CLI recusado nas rotas novas; token da Atlassian, id e nome da conta ausentes de logs e eventos.
- **e2e das telas:** axe nos dois temas, largura estreita, comparação com o mockup.
- **Roteiro manual (Luigi, passo a passo):** Jira real. Confere também o que o `GET /user` responde para uma conta de fora do site, que o teste simulado não prova.

## Riscos e decisões

- **ADR-0016 (novo): contas externas são vinculadas pelo próprio usuário.** Substitui a Q9. Registra a prova de posse pelo login no fornecedor, o token não guardado, a rota de volta única com propósito no `state` e a regra da P11.
- **Consentimento único por app na Atlassian:** risco fechado pela T01. A integração do tenant continuou funcionando e renovou o token depois do consentimento só com `read:me`. O plano B (segundo app OAuth) não é necessário.
- **Dado pessoal:** o nome da conta fica em `users`, e a conta do responsável, em `issues`. Nenhum dos dois sai pela API para outra pessoa, nem vai para log ou evento. O Admin vê só "Vinculada" ou "Não vinculada".
- **Login a partir do link do CLI:** quem abre `/minha-conta` sem sessão cai no Início depois do login. O retorno livre é proibido pela armadilha da 007; no Início, o passo "Vincular a conta do Jira" leva à tela.

### Decisões de margem

Aprovadas em 2026-12-14 e mantidas:

1. a volta do vínculo reutiliza a rota de callback das integrações;
2. passo informativo é marcado pelo usuário ("Marcar como feito");
3. os primeiros passos aparecem acima da Saúde da configuração;
4. trocar de conta é vincular de novo: a nova substitui a antiga numa transação, com os dois eventos;
5. sem o Jira conectado, o passo da conta aparece pendente, com o texto "O Jira ainda não está conectado…";
6. o plugin vai a 0.6.1.

Novas, aprovadas em 2026-12-15:

7. `issues.external_assignee_id`: coluna a mais, necessária para cumprir a P11;
8. vínculo antigo sem nome mostra só "Vinculada" até a próxima tarefa lida no Jira ou até a pessoa vincular de novo;
9. "Tudo pronto. Você já pode usar o Issue-Pilot." aparece ao marcar o último passo e some na próxima visita;
10. a lista volta a aparecer se um passo automático deixar de valer (conta desvinculada ou token de CLI vencido), a menos que a pessoa a tenha dispensado.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (HTTP do fornecedor só em `packages/integrations`; domínio puro; dados por `packages/db` com RLS)
- [x] Contrato atualizado antes do código
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; nenhuma variável nova
