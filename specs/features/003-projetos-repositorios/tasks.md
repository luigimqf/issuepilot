# Tarefas — Feature 003

> Gerado a partir de `plan.md` (aprovado em 2026-12-05). Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo. `[manual]` precisa do Luigi e de fornecedores reais (fora do CI). `[aprovação]` para até o Luigi aprovar.
> Pré-requisito: features 001 e 002 na main; `docker compose up -d postgres redis` para os testes; com o compose inteiro no ar, e2e com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`.

**Preparação do Luigi (só antes da T31):** o GitHub App de desenvolvimento da 002 com a Webhook URL `https://<túnel>/api/webhooks/github` e o evento `push` assinado; uma organização de teste com um repositório sem `CLAUDE.md`.

## Fase A — Contratos e testes

- [x] T01 Contrato OpenAPI, itens 1 a 8 do plano:
  - `includeArchived` em `GET /projects`;
  - 409 em `PATCH /projects/{id}`;
  - 424 em `POST /projects/{id}/repositories` e em `claude-md-check`;
  - descrições de permissão (`projects.manage` em qualquer escopo na listagem do GitHub; no tenant inteiro para criar) e mensagens;
  - `x-feature` com a 003 em `claude-md-check` e `POST /webhooks/github`, com a descrição do recebimento mínimo.

  Conferir se `x-feature` aceita mais de uma feature; se não aceitar, fica `003` e a descrição cita a outra. — **verificação:** `pnpm contract:check` passa
- [x] T02 [P] Modelo de dados, itens 1 a 5 do plano:
  - regras de `repositories`;
  - unicidade com arquivados e arquivar sem desvincular em `projects`;
  - `integration_by_github_installation` criada na 003 e função `jira_integrations_connected()`;
  - `webhook_deliveries` na 003 só com entregas processadas, retenção na 009;
  - novos `event_type`.

  — **verificação:** revisão do diff contra o plano; nenhuma referência a "Criada na feature 009" sobra para o lookup
- [x] T03 [P] Constituição: incluir `projects` na lista de módulos da API (§2), por decisão do plano. — **verificação:** diff de `specs/constitution.md` com só essa mudança
- [x] T04 `packages/contracts/src/projects.ts`:
  - `projectSchema`, `projectInputSchema`, `projectUpdateSchema`, `listProjectsQuerySchema`;
  - `repositorySchema`, `claudeMdCheckSchema`, `linkRepositoryInputSchema`, `availableGitRepositorySchema`;
  - `PROJECT_MESSAGES` (textos da spec);
  - exportação em `index.ts`.

  Teste primeiro: `packages/contracts/tests/projects-parity.test.ts` (Zod × OpenAPI, como `integrations-parity.test.ts`) e casos de validação (nome com 1 caractere, chave `pag` e `PAG-1` recusadas, `null` aceito, `archived` só no update). — **verificação:** testes do `packages/contracts` passam e o `catalog-parity.test.ts` da API continua verde
- [x] T05 Aceite, falhando:
  - `tests/acceptance/RF-004-projetos-repositorios.feature` com os 11 cenários da spec e `steps/projetos.steps.ts`;
  - tirar `@depende-003 @fixme` dos 2 cenários de `RF-001` e do de `RF-003`, com steps escritos;
  - `repositories` e `webhook_deliveries` nos exemplos de "RLS em todas as tabelas de negócio".

  — **verificação:** `pnpm test:e2e` lista os cenários novos e os destravados falhando pelo motivo esperado (rota 404, tabela inexistente, tela ausente); os demais continuam verdes
- [x] T06 Testes do banco, escritos antes da migração:
  - isolamento RLS de `repositories` e `webhook_deliveries` (ler, alterar e inserir cruzado; zero linhas sem tenant);
  - únicos `repositories (tenant_id, provider, external_id)`, `(tenant_id, full_name)` e `webhook_deliveries (tenant_id, provider, delivery_id)`;
  - FK composta `(tenant_id, project_id)`;
  - `integration_by_github_installation` (só `tenant_id`/`integration_id`, sem tenant definido, ignora `disconnected`);
  - `jira_integrations_connected` (só Jira `connected`).

  — **verificação:** `pnpm test --filter @issue-pilot/db` falha pelos motivos esperados

## Fase B — Backend

- [x] T07 [P] Domínio: `CLAUDE_MD_REQUIRED_SECTIONS` (D11, ordem do template), `checkClaudeMd(content | null)` e `formatMissingSections`. Teste primeiro:
  - válido; `null` → `missing`; vazio → `invalid` com as 6 seções;
  - sem uma e sem várias seções;
  - outra caixa conta; `#` e `###` não contam; título dentro de bloco de código cercado não conta;
  - espaços e `#` finais ignorados;
  - junção com ", ".

  — **verificação:** testes de `packages/domain` passam
- [x] T08 [P] Domínio: eventos `project.created|updated|archived|unarchived` e `repository.linked|unlinked|claude_md_checked` (construtores tipados, payload sem dados sensíveis) e `projectsVisibleTo(permissions)` → `null` (tenant inteiro) ou os ids. Teste primeiro: papel no tenant inteiro, só em projetos, misto. — **verificação:** testes de `packages/domain` passam
- [x] T09 Migração `0004_projects_repositories`:
  - schemas Drizzle (`schema/projects.ts` com `repositories`; `schema/webhooks.ts`) e enum `claude_md_status`;
  - `pnpm db:generate`;
  - parte manual depois de `--> statement-breakpoint`: RLS `ENABLE`/`FORCE`, policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid`, grants para `app_user`, as duas funções `SECURITY DEFINER` com `REVOKE`/`GRANT` e policy própria no padrão `security_definer_lookup`;
  - `migrations/down/0004_projects_repositories.sql`.

  — **verificação:** testes da T06 passam; `pnpm db:migrate:down` e `pnpm db:migrate` de novo rodam sem erro no banco local
- [x] T10 Repositórios do banco:
  - `projectsRepo`: `listProjects` (filtro por ids e arquivados, paginação, total, repositórios juntos), `findProject`, `findProjectByName`, `findProjectByKey`, `updateProject`;
  - `repositoriesRepo` (novo): `listByProject`, `findRepository`, `findByExternalId` com o nome do projeto, `insertRepository`, `deleteRepository`, `saveClaudeMdCheck`;
  - `webhookDeliveriesRepo` (novo): `insertDelivery` devolvendo "repetida" pelo único, `finishDelivery`;
  - `integrationsRepo`: `findByGithubInstallation`, `listConnectedJiraIntegrations`;
  - exportações em `index.ts`.

  Teste primeiro, no `packages/db`: filtro por ids, arquivados fora por padrão, segunda página, entrega repetida. — **verificação:** testes de `packages/db` passam
- [x] T11 [P] Integrations, GitHub:
  - `GitProvider.getBranchHead(repo, branch)` no `GithubGitProvider` (`GET /repos/{repo}/branches/{branch}`, 404 → `not_found`) e no fake;
  - o fake semeia, ao instalar com `fake-ok`, os repositórios `acme/payments` (válido), `acme/legacy` (sem `CLAUDE.md`), `acme/web` (sem "Exemplos de referência") e `acme/checkout` (válido), com `main` e commit conhecido;
  - `FAKE_GITHUB_COMMITS`, com o commit do `CLAUDE.md` válido de `acme/legacy`;
  - atualizar o comentário de cenários do fake.

  Teste primeiro: `getBranchHead` com `fetch` falso; repositórios e arquivos semeados; `getFile` no commit conhecido. — **verificação:** testes de `packages/integrations` passam
- [x] T12 Integrations, sincronização do Jira:
  - mover a lógica de `JiraWebhookSyncService.sync` para `syncJiraWebhook(deps, tenantId, { staleWebhookIds })` em `packages/integrations/src/jira/jira-webhook-sync.ts`, com uma interface de store;
  - `integrationsRepo.jiraWebhookStore(db)` como adaptador;
  - o service da API vira wrapper, sem mudar a assinatura pública.

  — **verificação:** `apps/api/tests/jira-webhook-sync.test.ts` e `integrations.test.ts` passam sem alteração; `pnpm lint` sem violação de fronteira
- [x] T13 API, projetos:
  - módulo `projects` com `GET|POST /projects` e `GET|PATCH /projects/{id}`;
  - filtro por acesso (`projectsVisibleTo`) e `includeArchived`;
  - 409 com as mensagens da spec (pré-checagem + `isUniqueViolation`, inclusive contra arquivado);
  - `POST` exige `projects.manage` no tenant inteiro; `PATCH` com `projectParam`;
  - eventos na mesma transação.

  Teste primeiro em `apps/api/tests/projects.test.ts`: criar; nome e chave duplicados (com arquivado); Developer e PO → 403 `FORBIDDEN`; Developer restrito vê só o seu; outro tenant e sem acesso → 404; Tech Lead restrito edita o próprio e recebe 404 no alheio; arquivar e desarquivar; eventos. — **verificação:** `projects.test.ts` passa
- [x] T14 API, gatilhos da sincronização do Jira: depois do commit, chamar `JiraWebhookSyncService.sync` ao criar com chave, mudar a chave, arquivar ou desarquivar projeto com chave; erro logado com `describeForLog`, sem mudar a resposta. Teste primeiro: com o Jira conectado (fake), o filtro registrado acompanha os quatro gatilhos; renomear sem mudar a chave não refaz; Jira fora → 201/200 e o webhook continua como estava. — **verificação:** casos novos em `projects.test.ts` passam
- [x] T15 API, repositórios:
  - `ClaudeMdCheckService`: `getBranchHead` + `getFile("CLAUDE.md")` naquele commit + `checkClaudeMd` + `saveClaudeMdCheck`, com evento só quando status ou seções mudam;
  - `GET /integrations/git/repositories` (`projects.manage` em qualquer escopo, `linkedProjectId`, `q`, 424 sem GitHub com "Conecte o GitHub para vincular repositórios.");
  - `GET|POST /projects/{id}/repositories` (existência por `listRepositories` → 404; 409 com o nome do projeto, inclusive por corrida; 424 com os textos da 002);
  - `DELETE /repositories/{id}` (permissão no projeto do repositório; 404 sem acesso).

  Teste primeiro em `apps/api/tests/repositories.test.ts`: os três status no vínculo; fora da instalação; já vinculado; GitHub ausente e revogado; Tech Lead restrito lista e vincula no próprio projeto; desvincular; eventos. — **verificação:** `repositories.test.ts` passa
- [x] T16 API, `POST /repositories/{id}/claude-md-check` (modo servidor): acesso ao projeto do repositório; corpo com `content`/`commitSha` → 400; 424 se o GitHub falhar. Teste primeiro: o arquivo muda no fake e a checagem atualiza status, commit e data; sem mudança, não grava evento; Developer com acesso pode; sem acesso → 404. — **verificação:** casos novos em `repositories.test.ts` passam
- [x] T17 API, `POST /webhooks/github`:
  - `rawBody: true` em `createApp` e na app dos testes;
  - verificação pelo `githubWebhooks`, com 401 para assinatura inválida;
  - só `push`;
  - lookup da instalação;
  - repositório vinculado e `ref` = `refs/heads/<default_branch>` do payload, `after` diferente de zeros;
  - `insertDelivery` (repetida → 200);
  - checagem no `after`, atualizando `default_branch` e `full_name`;
  - entrega `processed` ou `failed`; 202.

  Teste primeiro em `apps/api/tests/github-webhooks.test.ts`: assinatura inválida; outro evento; instalação desconhecida; outro branch; repositório não vinculado (os quatro últimos → 200 sem gravar); válido → 202 com `commitSha = after`; repetida; GitHub fora → `failed` e status igual. — **verificação:** `github-webhooks.test.ts` passa
- [x] T18 Worker, job `jira.webhooks.reconcile`: scheduler diário às 05:30 UTC na fila `integrations`; `listConnectedJiraIntegrations` + `syncJiraWebhook` em cada integração; uma falha não interrompe as outras; log sem mensagem de erro do banco. Teste primeiro em `apps/worker/tests/`: registra o webhook que faltou (filtro diferente; ids vazios com projeto mapeado); filtro igual não chama o Jira; integração com erro ignorada; falha numa e sucesso na outra. — **verificação:** testes do worker passam
- [x] T19 Aceite na camada de API: os cenários "Developer não cria projeto", "Usuário só vê projetos do próprio tenant", "Projeto de outro tenant pelo id" e "RLS em todas as tabelas de negócio" (com as tabelas novas). — **verificação:** esses cenários passam no `pnpm test:e2e`

## Fase C — Frontend

- [x] T20 [aprovação] Mockup `design/telas/projetos.html` a partir da tabela de textos da spec, com o CSS base de `usuarios-e-papeis.html`. Estados:
  - lista com e sem projetos, e arquivados;
  - novo e editar projeto (com a ajuda do campo de chave);
  - repositórios com os três selos e "ausente" como pendência bloqueante;
  - diálogo "Vincular repositório" (lista, já vinculado, sem GitHub com link para Integrações);
  - desvincular, revalidar;
  - visão de quem só lê (Developer).

  Textos fora da spec com selo "proposto". Junto: confirmar os textos "proposto (003)" do mockup de Mapeamento de status. Atualizar o status em `design/README.md`. — **verificação:** Luigi aprova o mockup e os textos; registro no Registro
- [x] T21 [P] Menu: item **Projetos** (`/projetos`) para todos os papéis. Teste primeiro em `apps/web/tests/menu.test.ts`: Developer, PO e Auditor veem o item. — **verificação:** `menu.test.ts` passa
- [x] T22 Tela Projetos, parte 1: página servidor (`force-dynamic` pelo layout) com `GET /projects?includeArchived=true`; lista; "Novo projeto"; editar; arquivar e desarquivar; mensagens de sucesso e de 409 da API; ações só com `projects.manage` (global ou do projeto). — **verificação:** cenários "Criar projeto", "Nome duplicado", "Chave Jira já usada" e "Developer vê só projetos com acesso" passam no aceite
- [x] T23 Tela Projetos, parte 2:
  - repositórios por projeto com os selos ("CLAUDE.md válido", "CLAUDE.md ausente" como pendência bloqueante, "CLAUDE.md incompleto: faltam {seções}");
  - diálogo "Vincular repositório" com `GET /integrations/git/repositories`;
  - aviso "Conecte o GitHub para vincular repositórios." com link para Integrações quando o GitHub não está conectado (`GET /integrations`);
  - 409 "já vinculado"; desvincular; revalidar.

  — **verificação:** os três cenários de vínculo, "Repositório já vinculado a outro projeto", "GitHub não conectado" e "Push corrige o CLAUDE.md" passam no aceite
- [x] T24 [P] Mapeamento de status: seletor de escopo (padrão da empresa ou projeto ativo), coluna de origem, "Personalizar" e "Usar o padrão", conforme o mockup aprovado; o `PUT` do projeto manda só as sobreposições. Teste primeiro em `tests/e2e/`: sobrepor um estado num projeto, ver a origem, voltar ao padrão. — **verificação:** e2e novo passa e os cenários de RF-006 continuam verdes
- [x] T25 [P] Usuários e papéis: campo Projeto do convite e da atribuição com os projetos ativos; nome do projeto no lugar de "· projeto"; tirar o comentário de pendência dos steps. — **verificação:** cenário "Convidar com papel restrito a projeto" passa no aceite e os demais de RF-003 continuam verdes
- [x] T26 e2e `tests/e2e/projetos.spec.ts`: axe sem violações sérias nos temas claro e escuro (lista, diálogo de vínculo, formulário), visão só leitura de Developer e PO, arquivar e desarquivar, desvincular, revalidar. — **verificação:** `projetos.spec.ts` passa

## Fase D — Fechamento

- [x] T27 Todos os testes de aceite passando (RF-004 + RF-001, RF-003 e RF-006 sem `@depende-003`), com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`. — **verificação:** saída do Playwright no Registro
- [x] T28 `pnpm lint && pnpm typecheck`, `pnpm test` e `pnpm build` verdes. — **verificação:** saídas resumidas no Registro
- [x] T29 Atualizar `spec.md` se algo mudou na execução; status → concluída; `specs/features/README.md` e `design/README.md` com o status. — **verificação:** diff revisado
- [x] T30 Adicionar ao `AGENTS.md` as armadilhas novas (no mínimo: repositórios e commits fixos do fake de GitHub; push processado na API na 003; `rawBody` na app dos testes). — **verificação:** diff revisado
- [x] T31 [manual] Roteiro com o GitHub real pelo túnel:
  - vincular um repositório real sem `CLAUDE.md` e ver "CLAUDE.md ausente";
  - fazer push de um `CLAUDE.md` válido no branch padrão e ver "CLAUDE.md válido" sem ação manual (entrega conferida no inspetor do ngrok);
  - criar e arquivar um projeto com chave do Jira e conferir o filtro do webhook em `GET /rest/api/3/webhook`.

  — **verificação:** resultados no Registro
- [x] T32 Rodar a skill `verificacao` e registrar o resultado. — **verificação:** resultado no Registro

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-05 — Spec aprovada pelo Luigi. Antes do plano, seis perguntas foram decididas por ele (spec › Decisões registradas):
  - o mockup é criado na fase de frontend;
  - a 003 traz o recebimento mínimo de `POST /webhooks/github`, só `push`;
  - `claude-md-check` no modo servidor, com botão na tela;
  - `projects.manage` em qualquer escopo na listagem do GitHub, e no tenant inteiro para criar;
  - arquivar mantém repositórios vinculados e a unicidade com arquivados, e desarquivar é permitido;
  - D11 só com títulos `##`, bastando o título.
- 2026-12-05 — Plano aprovado pelo Luigi, com estas decisões:
  - o push é processado na API antes do 202, sem fila e sem `bullmq` na API, porque o fake vive no processo da API e o e2e não sobe o worker; a 009 leva para a fila;
  - módulo `projects` na API, incluído na lista da constituição;
  - pontos de margem como propostos no plano: nome sensível a maiúsculas, chave não conferida no Jira, "faltam" com ", ", evento de checagem só quando muda, textos novos com selo "proposto" no mockup.
- 2026-12-05 — T01: OpenAPI com `includeArchived`, 409 no PATCH, 424 no vínculo e na revalidação, descrições de permissão e mensagens. `x-feature` é texto livre (nenhum script o valida): ficou um valor só, `003-projetos-repositorios`, em `claude-md-check` e `POST /webhooks/github`, com a 008 e a 009 citadas na descrição. O `PATCH` continua com `ProjectInput` (nome obrigatório): a tela manda o nome atual ao arquivar; chave omitida = sem mudança, `null` = remove. `pnpm contract:check` passa.
- 2026-12-05 — T02/T03: modelo de dados atualizado (unicidade com arquivados, regras de `repositories`, lookup do GitHub criado na 003, `jira_integrations_connected()`, `webhook_deliveries` só com entregas processadas, novos `event_type`); `projects` incluído na lista de módulos da constituição.
- 2026-12-05 — T04: `packages/contracts/src/projects.ts`. O teste novo `projects-parity.test.ts` falhou antes (20 de 22, schemas inexistentes; os 2 testes de contrato já passavam depois da T01) e passa depois. `packages/contracts`: 78 testes. `CLAUDE_MD_REQUIRED_SECTIONS` fica só no domínio (a tela já depende de `@issue-pilot/domain`).
- 2026-12-05 — T05:
  - `RF-004-projetos-repositorios.feature` (os 11 cenários da spec, sem mudar o texto) e `steps/projetos.steps.ts`. Os steps de tela supõem papéis e nomes que o mockup (T20) confirma: região por projeto, diálogos "Novo projeto" e "Vincular repositório", linhas por repositório.
  - Destravados os 2 cenários de projetos do RF-001 e o "Convidar com papel restrito a projeto" do RF-003 (tags `@depende-003 @fixme` removidas).
  - `repositories` e `webhook_deliveries` entraram no esquema de RLS. Para isso, o Contexto do RF-001 passou a semear um repositório e uma entrega por tenant (SQL cru como `app_user`, como os outros steps de RLS).
  - O push do aceite usa `FAKE_GITHUB_COMMITS`, exportado já nesta tarefa (só a constante; a semeadura é da T11), para os steps carregarem.
  - Falhas antes (subconjunto RF-001/RF-003/RF-004, portas 3100/3101), 26 cenários: no RF-001, `relation "repositories" does not exist` (no Contexto); no RF-004, rotas 404 (`POST /projects` → `NOT_FOUND`, inclusive o "Developer não cria projeto", que recebeu 404 em vez de 403) e tela ausente; no RF-003, o campo Projeto sem opção.
- 2026-12-05 — T06: `packages/db/tests/projects.test.ts` (RLS de `repositories` e `webhook_deliveries`, inclusive a conexão reaproveitada depois de `set_config` local; inserção cruzada; únicos; FK composta; repositório em dois tenants; as duas funções definer). Falhou antes, na semeadura: `relation "repositories" does not exist`. Os outros arquivos do `packages/db` continuaram verdes (80 testes).
- 2026-12-05 — T07/T08: `packages/domain/src/projects/`:
  - `claude-md.ts`: `CLAUDE_MD_REQUIRED_SECTIONS`, `checkClaudeMd`, `formatMissingSections`, `claudeMdCheckChanged`;
  - `access.ts`: `projectsVisibleTo`;
  - `project.ts`: `ProjectEventType` (entrou na união de `NewDomainEvent`) e `planProjectUpdate`, que decide mudanças, eventos e se o filtro do webhook do Jira muda. A regra é comparar a chave "efetiva" antes e depois (arquivado = sem chave): mudar a chave de um projeto arquivado não sincroniza.

  No lugar de "construtores tipados" dos eventos, ficou o tipo, mais `planProjectUpdate` e `claudeMdCheckChanged`, que decidem quais eventos gravar (o payload é montado na API, como na 002). O teste novo `packages/domain/tests/projects.test.ts` falhou antes (20 de 20, funções inexistentes) e passa depois. Domínio: 81 testes.
- 2026-12-05 — T09: migração `0004_projects_repositories`:
  - schemas `schema/projects.ts` (`repositories`, enum `claude_md_status`) e `schema/webhooks.ts`;
  - parte manual: RLS `ENABLE`/`FORCE` com `nullif`, `integration_by_github_installation(text)` e `jira_integrations_connected()`, ambas `SECURITY DEFINER`, com `REVOKE`/`GRANT`;
  - down em `migrations/down/`.

  As duas funções reaproveitam a policy `security_definer_lookup` de `integrations` (0002), e os grants de tabela vêm dos default privileges do bootstrap. `claude_md_missing_sections` ficou `NOT NULL DEFAULT '{}'` (modelo de dados ajustado: era "não obrigatório"). Testes da T06, antes `relation "repositories" does not exist`, passam: `packages/db` com 99 testes. `pnpm db:migrate:down` e `pnpm db:migrate` de novo rodaram sem erro (só NOTICEs do drizzle-kit).
- 2026-12-05 — T10:
  - `projectsRepo`: `listProjects` (filtro por ids visíveis, arquivados fora por padrão, ordem por nome sem diferenciar maiúsculas, paginação e total, repositórios juntos), `findProject` (com repositórios), `findProjectByName`/`findProjectByKey` (incluem arquivados), `updateProject`; `insertProject` passou a devolver a linha.
  - `repositoriesRepo` (novo): `insertRepository`, `findRepository`, `listByProject`, `findByExternalId` (com `projectName`), `listLinkedProjects` (mapa id externo → projeto, para `linkedProjectId`), `deleteRepository`, `saveClaudeMdCheck`.
  - `webhookDeliveriesRepo` (novo): `insertDelivery` devolve `null` na entrega repetida (`ON CONFLICT DO NOTHING`); `finishDelivery`.
  - Desvio do plano: os lookups sem tenant ficaram no `DbClient` (`findGithubInstallation`, `listConnectedJiraIntegrations`), ao lado de `listJiraWebhooksDueForRefresh`, e não em `integrationsRepo`, porque as funções definer rodam fora de `withTenant`.

  O teste novo `packages/db/tests/projects-repo.test.ts` falhou antes (9 de 9, funções inexistentes) e passa depois. `packages/db`: 108 testes, typecheck limpo.
- 2026-12-05 — T11:
  - `GitProvider.getBranchHead(repo, branch)` no adapter real (`GET /repos/{r}/git/ref/heads/{branch}`; `createBranch` passou a reaproveitá-lo) e no fake (`state.branchHeads`).
  - Com `fake-ok`, a instalação ganha `FAKE_GITHUB_REPOSITORIES`: `acme/payments` e `acme/checkout` válidos, `acme/legacy` sem CLAUDE.md, `acme/web` sem "Exemplos de referência". Os ids são fixos (1001–1004), o branch é `main` e o CLAUDE.md fica no branch e no sha do head. O commit `FAKE_GITHUB_COMMITS.legacyValidClaudeMd` traz um CLAUDE.md válido em `acme/legacy`.
  - A semeadura só acontece na primeira vez (reinstalar não desfaz mudanças do teste).
  - Os testes do pacote conferem os títulos `##` sem importar o domínio (`packages/integrations` não depende dele).

  Antes, 8 testes falharam (`getBranchHead is not a function`, `state.branchHeads` inexistente); depois, 123 testes passam no pacote e o typecheck está limpo.
- 2026-12-05 — T12: a regra saiu do service da API e foi para `syncJiraWebhook(deps, tenantId, { staleWebhookIds })` em `packages/integrations/src/jira/jira-webhook-sync.ts`.
  - Interfaces: `JiraWebhookStore` (`findJiraIntegration`, `readForSync`, `saveWebhook`) e `JiraWebhookSyncDeps` (`store`, `redis`, `issueTracker`, `webhookUrl`, `logger`).
  - Adaptador: `integrationsRepo.jiraWebhookStore(db)`.
  - `JiraWebhookSyncService` virou wrapper e manteve `sync`, `webhookUrl` e `withWebhookLock`; o logger do Nest segue sendo usado nos avisos.
  - `IntegrationCredentialsService.issueTracker` passou a aceitar `Pick<IntegrationRow, "id" | "externalAccountId">`, compatível com os chamadores.

  Sem teste novo (refatoração): `jira-webhook-sync.test.ts` e `integrations.test.ts` passam sem alteração (52). Typecheck da API limpo; eslint (fronteiras) e prettier sem violação.
- 2026-12-05 — T13: módulo `projects` na API (`apps/api/src/modules/projects`: controller, service, mappers, módulo; registrado no `AppModule`).
  - `GET /projects`: filtro de `projectsVisibleTo`, `includeArchived`, paginação.
  - `GET /projects/{id}`: 404 sem acesso, inexistente ou de outro tenant.
  - `POST /projects`: `projects.manage` no tenant inteiro.
  - `PATCH /projects/{id}`: `projectParam`; o plano vem de `planProjectUpdate` e, sem mudança, não grava evento.
  - 409 com os textos da spec: pré-checagem com arquivados e `isUniqueViolation` nos dois únicos (corrida).
  - Eventos `project.created` / `project.updated` (com as mudanças) / `project.archived` / `project.unarchived` na mesma transação.

  O teste novo `apps/api/tests/projects.test.ts` falhou antes (20 de 20 com 404, rota inexistente) e passa depois (20).
- 2026-12-05 — T14: depois do commit, `ProjectsService.afterCommit` chama `JiraWebhookSyncService.sync` quando o plano pede (criar com chave, mudar a chave, arquivar ou desarquivar com chave). A chamada é aguardada antes da resposta; um erro só gera `warn` com `describeForLog`. Casos novos em `projects.test.ts`:
  - "acompanha os quatro gatilhos; renomear não refaz": falhou antes (`expected null to be 'project IN (CHK)'`) e passa depois;
  - "Jira fora: resposta igual, webhook como estava" e "sem Jira conectado": já passavam antes, porque não havia sincronização; ficam como proteção.

  Total: 23 testes.
- 2026-12-05 — T15: no módulo `projects`:
  - `GithubAccessService`: GitHub ausente ou desconectado → 424 "Conecte o GitHub…"; `IntegrationError` → `providerFailure("github", code)`.
  - `ClaudeMdCheckService`: `read` com `getBranchHead` + `getFile("CLAUDE.md", sha)` + `checkClaudeMd`; `save` com evento só se `claudeMdCheckChanged`.
  - `RepositoriesService` e `RepositoriesController` com as quatro rotas.
  - `projects.manage` em qualquer escopo é conferido no service, porque o guard só exige no tenant ou num projeto da rota.
  - O `DELETE` confere a permissão no projeto do repositório com a mesma regra do guard (404 sem acesso, 403 sem permissão).
  - Pré-checagem de "já vinculado" por id externo ou por `full_name`, e o único do banco na corrida, com o mesmo 409.
  - `repositoriesRepo.findByFullName` novo.
  - Decisão de margem: o vínculo grava só `repository.linked`, com `claudeMdStatus` no payload. `repository.claude_md_checked` fica para as mudanças posteriores (push ou revalidação).

  O teste novo `apps/api/tests/repositories.test.ts` falhou antes: 14 de 15 com 404 (rotas inexistentes); "projeto inexistente → 404" já passava pelo mesmo motivo. Depois, os 15 passam.
- 2026-12-05 — T16: `POST /repositories/{id}/claude-md-check` em modo servidor. Corpo com `content` ou `commitSha` → 400 `VALIDATION_ERROR` "O envio do conteúdo do CLAUDE.md ainda não é aceito."; sem acesso → 404; GitHub fora → 424; desconectado → 424 "Conecte o GitHub…". Os 4 casos estão no mesmo arquivo da T15: falharam antes (404) e passam depois.
- 2026-12-05 — T17: `POST /webhooks/github`.
  - `rawBody: true` em `createApp` e na app dos testes (`createNestApplication`).
  - `GithubWebhooksController` (público): verificação pelo `githubWebhooks` antes do banco; inválida → 401.
  - `GithubWebhooksService`: só `push`. O payload é validado com zod e só os campos usados são lidos. `after` zerado (branch apagado) é ignorado. O tenant vem de `findGithubInstallation`. Depois: repositório vinculado + `ref = refs/heads/<default_branch do payload>` + `insertDelivery` na mesma transação (repetida → 200). A leitura do CLAUDE.md acontece no `after`, fora da transação. `save` atualiza `default_branch` e `full_name`, com o evento de ator `webhook`. A entrega termina `processed` ou `failed` (código do erro, sem mensagem) e a resposta é 202.
  - `webhookDeliveriesRepo.findDelivery` novo (testes e conferência).
  - Desvio do plano: `GithubWebhooksController` e `GET /integrations/git/repositories` ficaram no módulo `projects`, e não em `integrations`. Os dois dependem de `ClaudeMdCheckService` e de `repositoriesRepo`, e pôr em `integrations` criaria um ciclo entre módulos (`projects` já importa `integrations`).

  O teste novo `apps/api/tests/github-webhooks.test.ts` falhou antes (10 de 10 com 404) e passa depois (10). Suíte inteira da API: 225 testes, 18 arquivos.
- 2026-12-05 — T18: job `jira.webhooks.reconcile` no worker (`apps/worker/src/integrations/jira-webhooks-reconcile.ts`), agendado diariamente às 05:30 UTC na fila `integrations`, antes da renovação das 06:00.
  - O job chama `listConnectedJiraIntegrations` e, para cada integração, `syncJiraWebhook`, com o token renovado pelo mesmo caminho da API (`jiraAccessTokenFor`).
  - `IntegrationError` vira um resultado `error` com código; um erro inesperado vai para `onUnexpected`, cujo log mostra só o nome do erro, e o job segue para as outras integrações.
  - Novo helper `jiraWebhookUrl(base, id)` em `packages/integrations`, usado pela API e pelo worker.
  - O worker ganhou `webhookBaseUrl` (`WEBHOOK_BASE_URL || API_URL`, mesma regra da API); não há variável nova.

  O teste novo `apps/worker/tests/jira-webhooks-reconcile.test.ts` falhou antes ("Cannot find module …jira-webhooks-reconcile.js") e passa depois, com 3 casos: filtro diferente e webhook ausente registram; filtro igual não chama o Jira e integração com erro é ignorada; falha numa integração não para a outra. Worker com 9 testes; typecheck da API e do worker limpo; `jira-webhook-sync.test.ts` continua verde.
- 2026-12-05 — T19: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e --project aceite --grep "Developer não cria projeto|projetos do próprio tenant|Projeto de outro tenant|RLS em todas"` → 11 cenários passaram: "Developer não cria projeto", "Usuário só vê projetos do próprio tenant", "Projeto de outro tenant pelo id" e os 8 exemplos de "RLS em todas as tabelas de negócio", que já incluem `repositories` e `webhook_deliveries`. Antes da T13 os passos de projetos batiam em rota inexistente (404); antes da T09, as tabelas novas não existiam.
- 2026-12-05 — T20 (aguardando aprovação):
  - Mockup criado em `design/telas/projetos.html`, com o CSS base de `usuarios-e-papeis.html`.
  - Estados: lista, com arquivados, sem projetos, novo projeto (com e sem erro), editar/arquivar, vincular, já vinculado, sem GitHub, desvincular, mensagens de sucesso e visão do Developer.
  - Os textos fora da spec levam o selo "proposto".
  - `design/README.md` → "em aprovação".
  - Estado do resto: `pnpm lint` e `pnpm typecheck` limpos.
  - Parado à espera do Luigi, que precisa aprovar o mockup, os textos propostos e os textos "proposto (003)" do Mapeamento de status.
- 2026-12-05 — T20 aprovada pelo Luigi: mockup `design/telas/projetos.html`, todos os textos "proposto" (inclusive o comportamento de manter selecionáveis os repositórios já vinculados) e os textos "proposto (003)" do Mapeamento de status. `design/README.md` → "aprovado (feature 003)".
- 2026-12-05 — T21: item **Projetos** (`/projetos`, ícone `FolderGit2`) para todos os papéis (`permission: null`), entre Integrações e Mapeamento de status, como no mockup. Em `apps/web/tests/menu.test.ts`, o caso novo e as listas exatas atualizadas falharam antes (5 de 6) e passam depois (6).
- 2026-12-05 — T22: tela `apps/web/app/(console)/projetos`, com `page.tsx` (servidor), `actions.ts` (server actions) e `projects-screen.tsx` (cliente), seguindo o mockup aprovado.
  - A página carrega `GET /projects?includeArchived=true` paginando de 100 em 100; o filtro "Mostrar arquivados" é feito no cliente.
  - "Novo projeto" só aparece com `projects.manage` no tenant inteiro. Editar, arquivar, desarquivar, vincular e desvincular aparecem com `projects.manage` no tenant ou no projeto.
  - Os 409 aparecem no diálogo; os avisos de sucesso seguem o mockup.
- 2026-12-05 — T23: tela, parte 2.
  - Selos: válido; ausente + "Pendência bloqueante…"; incompleto com as seções separadas por ", "; não verificado.
  - Diálogo "Vincular repositório": lista vinda de `GET /integrations/git/repositories` por server action, com busca no cliente; repositórios já vinculados continuam selecionáveis e mostram "Vinculado a {projeto}".
  - Desvincular com confirmação; "Revalidar" para quem enxerga o projeto.
  - Desvio da tarefa: "GitHub não conectado" é detectado pelo 424 com o texto da spec de `GET /integrations/git/repositories`, e não por `GET /integrations`. Essa rota exige `integrations.manage`, que um Tech Lead não tem.
  - Ajustes nos passos de aceite, cujas suposições o mockup confirmou: "Novo projeto" usa `.first()`, porque o estado vazio repete o botão do cabeçalho como no mockup; vincular espera o diálogo fechar antes de navegar (era uma corrida: a navegação cortava a server action).
  - Resultado: `pnpm test:e2e --project aceite --grep "Projetos e repositórios"` → 11 de 11. Antes da tela, os cenários de interface falhavam porque `/projetos` não existia. A primeira rodada depois da tela teve 2 falhas, pelos motivos acima.
- 2026-12-05 — T24: seletor "Escopo" no Mapeamento de status.
  - O escopo vai na URL (`?projeto=<id>`, só projetos ativos e visíveis); a tela é remontada a cada troca de escopo.
  - Coluna "Origem" com "Definido no projeto" + "Usar o padrão" (rótulo acessível "Voltar ao padrão em {estado}", como no mockup) e "Padrão da empresa" + "Personalizar". Estado herdado fica só leitura.
  - "Usar o padrão" volta aos valores do padrão da empresa (a página também carrega `GET /status-mappings` sem projeto). O `PUT` do projeto manda só as sobreposições; uma lista vazia volta tudo ao padrão.
  - Os status do Jira vêm com `projectKey` quando o projeto tem chave.
  - Teste novo: `tests/e2e/mapeamento-projeto.spec.ts`. Antes: falhava por timeout em `getByLabel("Escopo")` (campo inexistente). Depois: passa, junto com os 10 de `integracoes.spec.ts`; RF-006 no aceite 5 de 5. Comentário do cabeçalho de RF-006 atualizado.
- 2026-12-05 — T25: Usuários e papéis.
  - A página carrega os projetos com `includeArchived=true` (paginando) e os repassa à tela por contexto React.
  - O campo Projeto do convite e da atribuição oferece só os ativos. Os selos mostram "· {nome do projeto}" e o rótulo de remover é "Remover papel {papel} em {projeto}"; um projeto fora da lista aparece como "projeto".
  - O comentário de pendência dos steps de RF-003 já tinha saído na T03.
  - Antes: "Convidar com papel restrito a projeto" falhava por timeout no `selectOption` (sem a opção "Pagamentos"). Depois: RF-003 no aceite 8 passam e 2 ficam pendentes (features 007 e 010).
  - e2e novo em `usuarios.spec.ts` (nome do projeto no selo; arquivado fora do campo): `usuarios.spec.ts` 11 de 11. A primeira rodada falhou por erro no próprio teste: o `PATCH` exige `name`.
- 2026-12-05 — T26: `tests/e2e/projetos.spec.ts`, com 5 testes: axe na lista, no formulário e no diálogo de vínculo (claro e escuro); Developer e PO sem ações de gestão; editar, arquivar e desarquivar; desvincular com confirmação e revalidar.
  - Antes: o teste de axe falhava com `color-contrast` nos selos "válido" (3,29, `#16a34a` sobre branco) e "incompleto" (3,18, `#d97706`), com o texto colorido como no mockup.
  - **Desvio visual do mockup:** nesses dois selos a cor ficou na borda e no ícone, e o texto na cor normal, como os status de Integrações. O vermelho do "ausente" tem contraste e ficou igual ao mockup.
  - Depois: 5 de 5.
- 2026-12-05 — T27: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` → **88 passed, 2 skipped**. Os pendentes são "Desativar usuário revoga tokens de CLI" (`@depende-007`) e "Admin informa a conta do Jira" (`@depende-010`). Nenhum cenário com `@depende-003` restante. RF-004: 11 de 11; RF-001, RF-003 e RF-006 verdes.
- 2026-12-05 — T28:
  - `pnpm lint` limpo. A primeira rodada acusou `no-useless-escape` em `mapeamento-projeto.spec.ts`: a regex tinha perdido uma barra e casava o estado sem os parênteses. Corrigida, o teste passa de novo.
  - `pnpm typecheck` limpo.
  - `pnpm test`: 639 testes passam (domain 81, integrations 123, contracts 78, config 7, db 108, web 8, worker 9, api 225).
  - `pnpm build`: 11 de 11.
- 2026-12-05 — T29:
  - `spec.md`: status concluída (com a T31 manual pendente) e seção nova "Mudanças na execução", que junta os desvios do Registro; nenhum muda o comportamento.
  - `specs/features/README.md`: status de 001 a 003; a linha de "001 é a próxima" estava desatualizada.
  - `design/README.md`: Projetos e Mapeamento de status marcados como implementados.
- 2026-12-05 — T30: `AGENTS.md` ganhou 8 armadilhas:
  - repositórios e commits fixos do fake de GitHub;
  - push processado na API, com o controller no módulo `projects`;
  - `rawBody` na app e nos testes;
  - `syncJiraWebhook` compartilhado, e o job de reconciliação também passa pelas integrações de teste no compose em modo real;
  - lookups definer no `DbClient`;
  - `PATCH /projects` exige `name`;
  - esperar a server action antes de navegar no e2e;
  - contraste de verde e âmbar.
- T31 (manual) fica para o Luigi: exige o GitHub App de desenvolvimento com a Webhook URL do túnel e uma organização de teste.
- 2026-12-05 — T32, skill `verificacao`:
  - **Comandos:** lint, typecheck e `pnpm test` limpos (639 testes); e2e e aceite com 88 passados e 2 pendentes das features 007 e 010; build ok.
  - **Spec:** os 11 cenários de RF-004 têm passo de aceite e passam. Nada foi implementado fora da spec; os desvios estão em "Mudanças na execução".
  - **Contrato:** `pnpm contract:check` ok; a paridade zod × OpenAPI passa; o 424 de `GET /integrations/git/repositories` está no contrato. O `modelo-de-dados.md` traz `repositories`, `webhook_deliveries` e as funções definer.
  - **Interface:** capturas a 1280 px e 390 px das telas Projetos (lista e diálogo de vínculo) e Mapeamento por projeto, comparadas com os mockups; layout e textos conferem. Ajuste: o ícone do selo agora não encolhe quando o texto quebra no celular.
  - **Higiene:** nenhuma variável nova (`WEBHOOK_BASE_URL` já estava no `.env.example`); nenhum `console.log`, `error.message` de banco em log ou domínio fixo.
  - **Em aberto:** T31, o roteiro manual com o GitHub real.
- 2026-12-05 — T31 (manual, feito pelo Luigi com o GitHub e o Jira reais; console em localhost com a WorkOS real; webhooks pelo túnel). Repositório de teste próprio, na conta pessoal, com a instalação restrita a ele. Luigi confirmou que os três passos do roteiro funcionaram:
  1. vincular o repositório sem `CLAUDE.md` mostrou "CLAUDE.md ausente";
  2. o push de um `CLAUDE.md` válido no branch padrão passou o selo a "CLAUDE.md válido" sem ação manual (entrega `push` pelo túnel);
  3. criar e arquivar um projeto com chave do Jira atualizou o filtro do webhook, conferido no `webhook_jql` da integração.

  Os códigos de resposta e os valores do filtro não foram anotados.
- 2026-12-05 — Revisão independente (rubrica de `docs/rubricas-revisao.md`; nenhum item com nota 1). Correções:
  - **Push que falhou não era reprocessado:** a reentrega do GitHub usa o mesmo `X-GitHub-Delivery` e caía no único de `webhook_deliveries`. Agora a reentrega de uma entrega `failed`, ou presa em `received` há mais de 5 minutos (processo interrompido), é retomada por `webhookDeliveriesRepo.claimDeliveryForRetry` (UPDATE condicional: duas reentregas simultâneas não processam a mesma entrega). Contrato (`openapi.yaml` › `receiveGithubWebhook`, `modelo-de-dados.md` › WebhookDelivery) atualizado antes do código. Testes novos em `packages/db/tests/projects-repo.test.ts` e `apps/api/tests/github-webhooks.test.ts`.
  - **Worker sem URL base dos webhooks:** sem `WEBHOOK_BASE_URL` nem `API_URL`, a reconciliação apagaria o webhook do Jira e registraria uma URL relativa. O worker agora recusa subir, como faz com `REDIS_URL` e `DATABASE_URL`.
  - `repository.claude_md_checked` vindo do push grava `actor_id = "github"` (nome do provedor, como pede o modelo), e não nulo.
  - A tela usa `formatMissingSections` do domínio no selo "CLAUDE.md incompleto".
  - Mantidos de propósito: o `linkedProjectId` de projeto que o usuário não enxerga (o 409 da spec já cita o nome do projeto, então esconder o id não protege nada e faria a tela oferecer um vínculo que dá 409) e a falta de "Desvincular" em projeto arquivado (igual ao mockup aprovado).
