# Plano técnico — Feature 003

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-05, com as decisões de 2026-12-05). Plano aprovado por Luigi em 2026-12-05.

## Resumo da abordagem

A feature fecha o CRUD de projetos sobre a tabela `projects`, que existe desde a 001. Ela cria a tabela `repositories` e lê o `CLAUDE.md` do GitHub por `GitProvider` para calcular `claude_md_status` com uma função pura do domínio (D11: títulos `##` fixos, basta o título existir). O status é calculado em três momentos: ao vincular, sob demanda (`POST /repositories/{id}/claude-md-check`, modo servidor) e no `push` ao branch padrão. Para receber o `push`, a feature traz o recebimento mínimo de `POST /webhooks/github`: assinatura, `webhook_deliveries` e lookup da instalação. Toda mudança no conjunto de projetos com chave do Jira chama, depois do commit, a sincronização do webhook do Jira da 002. Essa lógica sai da API para `packages/integrations`, para que um job diário novo do worker reconcilie as sincronizações que falharam. No console entram a tela **Projetos e repositórios**, o seletor de projeto no **Mapeamento de status** e os nomes de projeto que a 001 deixou pendentes (convite, atribuição e lista de usuários).

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `GET /projects`: parâmetro `includeArchived` (boolean, padrão `false`). A tela pede os arquivados; o seletor do mapeamento e o campo Projeto do convite não. A descrição esclarece que a lista vem filtrada por acesso (atribuição no tenant inteiro ou no projeto) e que cada projeto traz `repositories`.
2. `POST /projects`: descrição com as mensagens de 409 da spec ("Já existe um projeto com este nome." / "Esta chave do Jira já está ligada ao projeto {projeto}."). A unicidade inclui os arquivados. A permissão é `projects.manage` **no tenant inteiro**.
3. `PATCH /projects/{projectId}`: acrescentar a resposta `409` (nome ou chave duplicados). A descrição diz que mudar a chave e arquivar ou desarquivar acionam a sincronização do webhook do Jira e que a permissão vale com escopo do projeto.
4. `POST /projects/{projectId}/repositories`: acrescentar a resposta `424` (GitHub não conectado, com "Conecte o GitHub para vincular repositórios.", ou GitHub inacessível, com os textos da 002). Descrever os casos: 404 para repositório que a instalação não alcança e 409 com "Este repositório já está vinculado ao projeto {projeto}.". A resposta traz o `claudeMd` já calculado.
5. `DELETE /repositories/{repositoryId}`: a descrição diz que a permissão é a do projeto do repositório e que o `409` fica reservado para as features seguintes (tarefa em andamento); na 003 ele nunca ocorre.
6. `POST /repositories/{repositoryId}/claude-md-check`:
   - `x-feature` fica `003-projetos-repositorios, 008-saude-configuracao`, o mesmo formato de lista que o contract-check aceitar (conferir na T01; se ele só aceitar um valor, fica `003` e a descrição cita a 008).
   - A descrição diz que sem corpo o servidor lê do GitHub (003) e que `content`/`commitSha` chegam com a 008. Até lá, um corpo com esses campos recebe 400.
   - Acrescentar a resposta `424`.
   - Permissão: acesso ao projeto, sem `x-permission`, como hoje (o plugin também usa).
7. `GET /integrations/git/repositories`: a descrição diz que `projects.manage` vale em qualquer escopo e que, sem o GitHub conectado, a resposta é 424 com "Conecte o GitHub para vincular repositórios.".
8. `POST /webhooks/github`:
   - `x-feature` fica `003-projetos-repositorios, 009-workflow-sync` (mesma ressalva do item 6).
   - A descrição diz que, na 003, só `push` ao branch padrão de repositório vinculado é processado, **antes da resposta** (202). Os outros eventos, ou o push em branch ou repositório não vinculado, recebem 200 e nada é gravado. Entrega repetida também recebe 200.
   - A 009 estende o endpoint para PR, instalação e fila.

### `contracts/modelo-de-dados.md`

1. `Repository`: regra de `claude_md_commit_sha` = commit do branch padrão lido, ou o `after` do push. `claude_md_missing_sections` fica vazio quando o status é `missing`. Exclusão física (gera `repository.unlinked`). Quem lê e quem escreve, como em `projects`.
2. `Project`: a unicidade de nome (sensível a maiúsculas, como a constraint atual) e de chave inclui os arquivados. Arquivar não desvincula repositórios.
3. `Integration`: `integration_by_github_installation` passa a ser "Criada na feature 003" (antes, 009). Função nova `jira_integrations_connected()` → `(tenant_id, integration_id)` das integrações Jira `connected`, para a reconciliação diária do webhook.
4. `WebhookDelivery`: criada na 003, que grava só entregas processadas (push no branch padrão de repositório vinculado). A retenção de 30 dias (job diário) fica com a 009, que passa a gravar todos os eventos.
5. `DomainEvent` (exemplos de `event_type`): `project.created`, `project.updated`, `project.archived`, `project.unarchived`, `repository.linked`, `repository.unlinked`, `repository.claude_md_checked`.

### `packages/contracts` (Zod espelhando o OpenAPI)

`src/projects.ts`, novo, com:
- `projectSchema`, `projectInputSchema` (nome de 2 a 120 caracteres com `trim`; chave `^[A-Z][A-Z0-9_]+$` ou nulo) e `projectUpdateSchema` (com `archived`);
- `repositorySchema`, `claudeMdCheckSchema`, `linkRepositoryInputSchema`, `availableGitRepositorySchema`, `listProjectsQuerySchema`;
- `PROJECT_MESSAGES`, com os textos da spec;
- `CLAUDE_MD_REQUIRED_SECTIONS`, reexportado do domínio para a tela (ver Riscos).

O teste de paridade de catálogo (`catalog-parity.test.ts`) é estendido se cobrir operações.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/projects.ts`, `packages/contracts/src/index.ts` |
| Domínio | `checkClaudeMd(content: string \| null)` → `{ status: "missing" \| "invalid" \| "valid", missingSections }` (só `##`, sem diferenciar maiúsculas, ignora espaços e `#` finais e títulos dentro de bloco de código cercado); `CLAUDE_MD_REQUIRED_SECTIONS` (D11, na ordem do template); `formatMissingSections` (junta com ", "); tipos e construtores dos eventos de projeto e repositório; `projectsVisibleTo(permissions)` → `null` (todos) ou a lista de ids, a partir de `EffectivePermission` | `packages/domain/src/projects/claude-md.ts`, `packages/domain/src/projects/events.ts`, `packages/domain/src/projects/access.ts`, `packages/domain/src/index.ts` |
| Banco | Migração `0004_projects_repositories`: tabelas `repositories` e `webhook_deliveries` (com `tenant_id`, FK composta, RLS `ENABLE` + `FORCE` e policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid`, grants para `app_user`); enum `claude_md_status` (está no modelo, mas ainda não existe no banco: nasce nesta migração); únicos `repositories (tenant_id, provider, external_id)`, `repositories (tenant_id, full_name)` e `webhook_deliveries (tenant_id, provider, delivery_id)`; funções `SECURITY DEFINER` `integration_by_github_installation(text)` e `jira_integrations_connected()` com `REVOKE`/`GRANT` e policy própria no padrão `security_definer_lookup`. A parte manual vai depois de `--> statement-breakpoint`. Down em `migrations/down/0004_projects_repositories.sql` | `packages/db/src/schema/projects.ts` (novo: `repositories`; `projects` continua em `identity.ts`), `packages/db/src/schema/webhooks.ts` (novo), `packages/db/src/schema/index.ts`, `packages/db/migrations/0004_*.sql`, `packages/db/migrations/down/0004_*.sql` |
| Banco (repositórios) | `projectsRepo`: `listProjects(tx, { projectIds, includeArchived, page, pageSize })` com repositórios e total, `findProject`, `findProjectByName`, `findProjectByKey` (para a mensagem do 409), `insertProject` (já existe), `updateProject`. `repositoriesRepo` (novo): `listByProject`, `findRepository`, `findByExternalId` (com o nome do projeto), `insertRepository`, `deleteRepository`, `saveClaudeMdCheck`. `webhookDeliveriesRepo` (novo): `insertDelivery` (o único → repetida), `finishDelivery`. `integrationsRepo`: `findByGithubInstallation(db, installationId)` (função definer), `listConnectedJiraIntegrations(db)` e `jiraWebhookStore(db)`, o adaptador da sincronização movida | `packages/db/src/repositories/projects.ts`, `repositories.ts` (novo), `webhook-deliveries.ts` (novo), `integrations.ts`, `packages/db/src/index.ts` |
| Integrations | `GitProvider.getBranchHead(repo, branch)` → sha do commit, porque `claude_md_commit_sha` é commit e o `GitFile.sha` é do blob; implementado no `GithubGitProvider` (`GET /repos/{repo}/branches/{branch}`) e no fake. Fake: ao instalar (`fake-ok`), semeia repositórios fixos com o `CLAUDE.md` no `main`: `acme/payments` válido, `acme/legacy` sem arquivo, `acme/web` sem "Exemplos de referência", `acme/checkout` válido. Também exporta `FAKE_GITHUB_COMMITS`, commits conhecidos com conteúdo (ex. o `CLAUDE.md` válido de `acme/legacy`) para o teste mandar no `after` do push sem mexer no fake. `syncJiraWebhook(deps, tenantId, { staleWebhookIds })` sai da API e vem para cá com uma interface de store (mesmo padrão de `jiraAccessTokenFor`), sem mudar o comportamento | `packages/integrations/src/git/git-provider.ts`, `github/github-git-provider.ts`, `fake/fake-integrations.ts`, `jira/jira-webhook-sync.ts` (novo), `index.ts` |
| API | Módulo novo `projects`: `ProjectsController`, `ProjectsService`, `RepositoriesController` e `RepositoriesService` (vínculo, desvínculo, checagem) e `ClaudeMdCheckService`, a única porta de leitura e gravação do status, usada no vínculo, sob demanda e no push. No módulo `integrations`: `GET /integrations/git/repositories` (com `linkedProjectId`), `GithubWebhooksController` (`POST /webhooks/github`, corpo cru) e `JiraWebhookSyncService` reduzido a um wrapper de `syncJiraWebhook`. `rawBody: true` em `NestFactory.create`, inclusive na app dos testes. Permissão: `@RequirePermission("projects.manage", { projectParam })` nas rotas de projeto; nas de repositório (`DELETE`, `claude-md-check`), o service resolve o projeto do repositório e aplica a mesma regra do guard (404 sem acesso, 403 sem permissão); `GET /integrations/git/repositories` usa uma checagem "em qualquer escopo". Sincronização do Jira depois do commit, com o erro só logado (`describeForLog`) | `apps/api/src/modules/projects/*` (novo), `apps/api/src/modules/integrations/git-repositories.controller.ts`, `github-webhooks.controller.ts`, `jira-webhook-sync.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/app.ts`, `apps/api/src/common/guards/*` |
| Worker | Job diário `jira.webhooks.reconcile` na fila `integrations` (às 05:30 UTC, antes da renovação das 06:00): lista as integrações Jira conectadas (`jira_integrations_connected`) e chama `syncJiraWebhook` em cada uma. Quando o filtro já bate, nada vai ao Jira. Um erro numa integração não para as outras | `apps/worker/src/integrations/jira-webhooks-reconcile.ts` (novo), `apps/worker/src/queues.ts` |
| Web | Tela `/projetos`: lista (com seção de arquivados), "Novo projeto", editar e arquivar, repositórios com selos, "Vincular repositório" (aviso com link para Integrações sem GitHub), desvincular e botão de revalidar. Item **Projetos** no menu, visível para todos os papéis; quem não tem `projects.manage` só lê. Seletor de escopo no Mapeamento de status (mockup da 002, visão "por projeto"). Convite e atribuição com os projetos ativos; lista de usuários com o nome do projeto no lugar de "· projeto". Valores compartilhados entre servidor e cliente num arquivo sem `"use client"` | `apps/web/app/(console)/projetos/{page.tsx,projects-screen.tsx,actions.ts,labels.ts}`, `apps/web/app/(console)/mapeamento-de-status/*`, `apps/web/app/(console)/usuarios/*`, `apps/web/lib/menu.ts`, `design/telas/projetos.html` |
| Infra / configuração | Nenhuma variável nova (`GITHUB_APP_WEBHOOK_SECRET` e `WEBHOOK_BASE_URL` já existem). No teste manual, a Webhook URL do GitHub App de desenvolvimento aponta para `https://<túnel>/api/webhooks/github` (já configurada na T27 da 002) | — |

### Fronteiras de import

- `packages/domain` não importa nada de fornecedor nem de I/O. `checkClaudeMd` recebe só texto.
- O Drizzle aparece só em `packages/db`. A API e o worker chamam os repositórios e passam a transação.
- `packages/integrations` não depende de `packages/db`: a sincronização movida recebe a store por interface, e `packages/db` fornece o adaptador.

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 001 (spec, Registro T18/T19) | `RF-001`: "Usuário só vê projetos do próprio tenant" e "Projeto de outro tenant pelo id" (`@depende-003 @fixme`) | Steps contra `GET /projects` e `GET /projects/{id}`; tirar as tags |
| 001 | `RF-003`: "Convidar com papel restrito a projeto" (`@depende-003 @fixme`); campo Projeto só com "Tenant inteiro" | Campo Projeto preenchido com `GET /projects`; step pela UI; tirar as tags |
| 001 | Papel restrito aparece como "· projeto" na lista de usuários | Nome do projeto vindo de `GET /projects?includeArchived=true` |
| 001 | `RF-001` "RLS em todas as tabelas de negócio" | `repositories` e `webhook_deliveries` entram nos exemplos do esquema e em `packages/db/tests/isolation.test.ts` |
| 002 (spec e T17) | Acionar `JiraWebhookSyncService.sync` quando o conjunto de projetos com chave do Jira muda | Depois do commit em: criar com chave, mudar a chave, arquivar ou desarquivar projeto com chave |
| 002 (segunda revisão, R3) | Reconciliação do webhook que falhou ao conectar ou numa sincronização | Job diário `jira.webhooks.reconcile` (worker) |
| 002 (T25, `RF-006`) | Seletor de projeto no Mapeamento de status; cenário por projeto só pela API | Seletor na tela; e2e da visão por projeto (o cenário de aceite continua pela API, como está) |
| 002 (T12) | `getFile` devolve `null` também para repositório fora da instalação | No vínculo, a existência é conferida por `listRepositories` (404 se não estiver lá) antes de ler o arquivo |

## Estratégia de testes

Cada teste é escrito antes da implementação e precisa falhar pelo motivo esperado.

- **Aceite (`tests/acceptance/RF-004-projetos-repositorios.feature` + `steps/projetos.steps.ts`):** os 11 cenários da spec.
  - Pela UI: "Criar projeto", "Nome duplicado", "Chave Jira já usada", os três de vínculo (válido, ausente, incompleto), "Repositório já vinculado a outro projeto", "GitHub não conectado" e "Developer vê só projetos com acesso".
  - Pela API: "Developer não cria projeto" (403 `FORBIDDEN`).
  - "Push corrige o CLAUDE.md": o step monta um `push` assinado com `FAKE_WEBHOOK_SECRETS.github`, com a instalação devolvida por `World.connectIntegration` e o `after` de `FAKE_GITHUB_COMMITS`, manda para `POST /webhooks/github` e confere o selo na tela, sem ação manual.
  - Também os cenários herdados de `RF-001` e `RF-003` (tabela acima).
- **e2e (`tests/e2e/projetos.spec.ts`):**
  - axe sem violações sérias nos temas claro e escuro;
  - menu e somente leitura para Developer e PO;
  - arquivar e desarquivar;
  - desvincular;
  - revalidar sob demanda;
  - seletor de projeto no Mapeamento de status (herdar e sobrepor).
- **API (Vitest + Postgres real, `apps/api/tests/`):**
  - `projects.test.ts`: CRUD, duplicidades (nome e chave, inclusive contra arquivado; o 23505 vira a mensagem certa), filtro por acesso (tenant inteiro × projeto), 404 de outro tenant e sem acesso, 403 para Developer e PO, Tech Lead restrito só edita o próprio projeto, eventos gravados, sincronização chamada nos quatro gatilhos e não chamada quando a chave não muda, falha do Jira sem quebrar a resposta.
  - `repositories.test.ts`: vínculo com os três status; 404 fora da instalação; 409 já vinculado (inclusive por corrida, pelo único do banco); 424 sem GitHub e com GitHub revogado; desvínculo; checagem sob demanda (status muda, evento só quando muda, corpo com `content` → 400); listagem disponível com `linkedProjectId` e acesso do Tech Lead restrito.
  - `github-webhooks.test.ts`: assinatura inválida → 401; evento que não é push → 200 sem gravar; instalação desconhecida → 200; branch que não é o padrão → 200; repositório não vinculado → 200; push válido → 202 e status atualizado com `commitSha = after`; repetida → 200; falha do GitHub → entrega `failed` e o status não muda.
  - `jira-webhook-sync.test.ts`: continua passando sem mudança depois da extração (prova de comportamento igual).
- **Banco (`packages/db/tests/`):**
  - isolamento RLS de `repositories` e `webhook_deliveries` (ler, alterar e inserir cruzado; zero linhas sem tenant);
  - únicos de repositório e de entrega;
  - FK composta `(tenant_id, project_id)`;
  - as funções definer devolvem só as colunas previstas, sem tenant definido, e não enxergam integração desconectada;
  - migração e down aplicados num banco limpo.
- **Worker (`apps/worker/tests/`):** reconciliação registra o webhook que faltou (filtro diferente ou ids vazios), não chama o Jira quando bate, ignora integração com erro e segue depois de falha numa integração.
- **Unitários (`packages/domain`, `packages/integrations`):**
  - `checkClaudeMd`: válido, ausente (`null`), vazio, sem uma ou várias seções, título com outra caixa, `#` e `###` não contam, título em bloco de código não conta, espaços e `#` finais;
  - `formatMissingSections`;
  - `projectsVisibleTo`;
  - `GithubGitProvider.getBranchHead` com `fetch` falso;
  - repositórios semeados do fake.

## Riscos e decisões

- **Webhook processado na API, sem fila (mudança em relação à opção aprovada):** a recomendação aprovada falava em fila para o worker com `bullmq` na API. Ao detalhar, encontrei dois impedimentos. (1) O estado dos adapters fake vive no processo da API (armadilha do AGENTS.md): um worker com fakes não enxerga a instalação nem os repositórios. (2) O e2e só sobe a API e o console. Proposta: na 003, o push é processado dentro da requisição, antes do 202 (uma chamada de branch e uma de arquivo ao GitHub, dentro do prazo de 10 s do GitHub), e a 009 leva o processamento para a fila quando montar o pipeline de webhooks. Com isso, a dependência nova some. **Confirmado pelo Luigi em 2026-12-05.**
- **Dependências novas:** nenhuma (sem `bullmq` na API pela decisão acima).
- **Módulo `projects` na API:** a constituição lista os módulos `identity, workflow, specs, rules, knowledge, integrations, audit, config-health`, sem projetos. O contrato tem a tag `projects`, e os projetos não cabem bem em nenhum dos módulos listados. Decisão (Luigi, 2026-12-05): criar `apps/api/src/modules/projects` e incluí-lo na lista da constituição nesta feature, sem ADR.
- **Sincronização do Jira depois do commit, sem falhar a requisição:** criar ou editar o projeto não espera o Jira dar certo. Se falhar, o erro é logado, e o job diário refaz. A resposta não informa a falha, porque a spec não tem texto para isso.
- **Leitura consistente do `CLAUDE.md`:** no vínculo e na checagem sob demanda, a API pega o commit do branch padrão (`getBranchHead`) e lê o arquivo nesse commit; no push, lê no `after`. O `default_branch` e o `full_name` do repositório são atualizados pelo push (repositório renomeado ou branch padrão trocado).
- **`CLAUDE.md` lido como dado:** o conteúdo nunca vai a modelo nem a log. Só os títulos são comparados, e nada do conteúdo é gravado.
- **Pontos em que a spec deixa margem (aprovados com o plano pelo Luigi em 2026-12-05; os textos são confirmados na aprovação do mockup):**
  - nome duplicado compara exatamente como a constraint atual (sensível a maiúsculas; "Pagamentos" e "pagamentos" coexistem);
  - a chave do Jira não é conferida no Jira ao salvar (o Jira pode nem estar conectado);
  - "faltam {seções}" usa "faltam" sempre, com as seções separadas por ", " (os nomes contêm " e ");
  - vincular a um projeto arquivado é permitido pela API, mas a tela esconde o botão;
  - `repository.claude_md_checked` só é gravado quando status ou seções faltando mudam (um push no branch padrão sem mudar o `CLAUDE.md` não gera evento);
  - textos novos fora da spec (botão de revalidar, 404 "Repositório não encontrado no GitHub.", rótulo "Arquivados", ações de editar e arquivar) entram no mockup com selo "proposto" e só valem depois da sua aprovação, como na 002;
  - os textos de escopo e origem do mockup de Mapeamento de status (marcados "proposto (003)") são confirmados na mesma aprovação.
- **Acesso a dados de outro projeto nas mensagens de 409:** "já ligada ao projeto {projeto}" e "já vinculado ao projeto {projeto}" podem citar um projeto que um Tech Lead restrito não enxerga. É o que a spec pede, e só o nome aparece.
- **Volume de `webhook_deliveries` sem retenção na 003:** como só são gravadas entregas processadas (push no branch padrão de repositório vinculado), o volume é baixo até a 009 trazer a retenção.
- **Corrida no vínculo:** dois vínculos simultâneos do mesmo repositório são resolvidos pelo único do banco (`isUniqueViolation`), que vira o 409 com o nome do projeto.
- **ADR:** nenhuma decisão desta feature muda a constituição ou a stack além do módulo `projects` acima.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (domínio sem fornecedor; ORM só em `packages/db`; adapters por interface; o módulo `projects` vai ser acrescentado à lista)
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; nenhuma variável nova
