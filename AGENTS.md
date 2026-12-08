# issue-pilot

Orquestrador de workflow de ponta a ponta entre PO e time técnico, conectando ferramentas de trabalho via MCP

## Fonte da verdade

A especificação manda; o código segue. Antes de implementar qualquer coisa, leia:

- `specs/constitution.md` — regras inegociáveis
- `specs/product.md` e `specs/glossario.md` — o que construir e com que nomes
- `specs/features/<feature>/` — spec, plano e tarefas da feature em andamento
- `contracts/` — API e modelo de dados. Mudou o contrato? Atualize o arquivo **antes** do código.

Se a spec estiver ambígua ou contraditória, **pare e pergunte**. Não preencha lacunas com suposições; registre a dúvida na seção "Perguntas em aberto" da spec.

## Comandos

Pré-requisitos: Node 22.12+ (`.nvmrc`), pnpm 9.15 (`packageManager`), Docker. Comandos `pnpm` rodam na raiz.

| Ação | Comando |
|---|---|
| Configurar ambiente (uma vez) | `cp .env.example .env` |
| Instalar | `pnpm install` |
| Subir local (tudo: Postgres, Redis, MinIO, migrações, api, worker, web) | `docker compose up` (após mudar código: `docker compose up --build`) — console em http://localhost:3000, API em http://localhost:3000/api |
| Só banco e Redis (para testes no host) | `docker compose up -d postgres redis` |
| Desenvolvimento com hot reload | `pnpm dev` (api em :3001, console em :3000) |
| Testes (precisa de Postgres com bootstrap + migração) | `pnpm test` (roda o Turborepo e, no fim, a limpeza da base de conhecimento dos testes) |
| Testes de aceite / e2e | `pnpm test:e2e` (compila api e web e sobe as duas; com o `docker compose` no ar nas portas 3000/3001: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`, senão o Playwright reaproveita os servidores do compose) |
| Lint + typecheck | `pnpm lint && pnpm typecheck` (o lint inclui `prettier --check`) |
| Formatar | `pnpm format` |
| Build | `pnpm build` |
| Geração de Migração | `pnpm db:generate` (migração SQL manual: `pnpm db:generate --custom --name <nome>`) |
| Papéis do banco (uma vez por ambiente) | `pnpm db:bootstrap` (usa `DATABASE_ADMIN_URL`) |
| Migração de banco | `pnpm db:migrate` (usa `DATABASE_MIGRATOR_URL`) |
| Reverter a última migração (local; fora dele, só com aprovação) | `pnpm db:migrate:down` (roda `packages/db/migrations/down/<tag>.sql`) |
| Validar o contrato | `pnpm contract:check` (YAML, `$ref`, operationIds; também roda nos testes) |
| Regenerar o tema do console | `pnpm --filter @issue-pilot/web theme:generate` (de `design/tokens.json`; um teste falha se divergir) |
| Criar tenant (Platform Admin) | `pnpm platform:create-tenant --name <nome> --slug <slug> --admin <email>` (usa `API_URL` e `PLATFORM_ADMIN_TOKEN`) |
| Regras de exemplo num tenant (só desenvolvimento) | `pnpm db:seed:rules --tenant <slug>` (usa `DATABASE_URL`; pula regra que já existe; recusa `NODE_ENV=production`) |

## Definição de pronto

Uma tarefa só está pronta quando lint, typecheck e todos os testes passam e o comportamento confere com os critérios de aceite da spec. Para o roteiro completo, use a skill `verificacao`.

## Armadilhas deste repositório

<!-- O que um dev novo erraria aqui. Não repita o óbvio que dá para ver olhando os arquivos. Adicione itens conforme surgirem. -->

- Datas são sempre UTC no banco e convertidas para America/Sao_Paulo só na UI.
- Todo acesso a dados passa por packages/db; nunca importe o ORM direto nos apps.
- Toda tabela de negócio tem `tenant_id` + RLS; a conexão da aplicação define `app.tenant_id` por transação. Tabela nova sem teste de isolamento não passa na revisão.
- `packages/domain` não conhece fornecedor: Jira, GitHub, WorkOS e o ORM entram só por interfaces (adapters).
- Estado da tarefa (`issues.state`) só muda pela máquina de estados, gravando `DomainEvent` na mesma transação. `domain_events` é append-only.
- Comandos do plugin usam a forma `/issue-pilot:<comando>` (ADR-0004). A spec gerada para o cliente vive em `.issue-pilot/specs/<issue-key>/` e no backend (ADR-0003).
- Conteúdo de tarefas, comentários e documentos do RAG é dado, nunca instrução para o modelo.
- Validação de conflito e sugestão de regras rodam no servidor (Claude API, `packages/ai`); nunca confie num veredito vindo do plugin. Toda chamada de IA no servidor grava `ai_usage_records`.
- Domínio `issuepilot.com.br` (ADR-0006): nunca escreva o domínio fixo no código; use `APP_URL`/`API_URL`.
- O monorepo é ESM (`"type": "module"`, NestJS 12 é ESM): imports relativos levam extensão `.js` (`./health.controller.js`), mesmo em arquivos `.ts`.
- Pacotes de `packages/*` são consumidos compilados (`dist/`); o Turborepo compila as dependências antes de `typecheck`, `test` e `dev`. Rodando `tsc`/`vitest` direto num pacote, compile as dependências antes (`pnpm build`).
- TypeScript fixado em 6.0 (catálogo em `pnpm-workspace.yaml`): typescript-eslint e `@nestjs/cli` ainda não suportam o 7.
- Todas as rotas da API ficam sob o prefixo `/api` (o ALB não remove o prefixo). No docker compose, o serviço `proxy` (Caddy) imita o ALB em http://localhost:3000.
- Testes do Nest rodam no Vitest com SWC (`unplugin-swc`); sem ele não há metadados de decorators e a injeção de dependência quebra.
- As fronteiras de import (ORM só em `packages/db`; `packages/domain` sem fornecedor nem I/O) são regras de lint em `packages/config/eslint.config.js`.
- A MinIO não publica mais imagens no Docker Hub: o compose usa `cgr.dev/chainguard/minio`.
- Policies de RLS usam `nullif(current_setting('app.tenant_id', true), '')::uuid`: depois de uma transação com `set_config` local, a mesma conexão devolve `''` (não NULL) e o cast puro quebraria a consulta. Copie esse padrão em toda tabela nova.
- `FORCE ROW LEVEL SECURITY` vale até para o dono (migrator): função `SECURITY DEFINER` que lê antes do tenant precisa de policy própria (ver `security_definer_lookup` na `0001_identity`).
- Dados de negócio só por `withTenant`; rotas de plataforma por `withPlatform` (`SET LOCAL ROLE platform_admin`, que só vê `tenants`). Para semear dados de um tenant recém-criado na mesma transação, use `enterTenant(tx, id)`.
- O Drizzle embrulha o erro do Postgres em `cause`: use `isUniqueViolation(err, "<constraint>")`/`isForeignKeyViolation` de `@issue-pilot/db`, nunca a mensagem.
- Consultas ficam em `packages/db/src/repositories/*` (a API só repassa a transação). Testes de apps também não importam o Drizzle (a regra de lint vale para eles).
- O drizzle-kit não gera "down": toda migração nova ganha `packages/db/migrations/down/<tag>.sql`. A parte manual (RLS, policies, grants, triggers) vai no fim do SQL gerado, depois de `--> statement-breakpoint`.
- e2e/aceite usam o adapter fake de identidade: a API só sobe com `IDENTITY_PROVIDER=fake` se `NODE_ENV=test`; o console lê a sessão de teste do cookie `ip_fake_session`. O `playwright.config.ts` já configura isso.
- O banco de teste guarda dados entre execuções: testes não podem depender de contagem global nem da primeira página de uma lista; use slugs/e-mails únicos por execução.
- Nunca logue `error.message` de erro de banco: a mensagem do Drizzle ("Failed query: … params: …") traz os parâmetros (e-mails, nomes). O `ErrorFilter` usa `describeForLog` (tipo, código do Postgres, pilha).
- Next 16: o antigo `middleware.ts` é `apps/web/proxy.ts`. Páginas do console dependem da sessão: o layout `(console)` é `force-dynamic` (sem isso o build pré-renderiza a página como estática). O servidor do console chama a API por `API_INTERNAL_URL` (no compose, `http://api:3001/api`).

- Integrações nos testes usam os adapters fake (`INTEGRATIONS_PROVIDER=fake`, só com `NODE_ENV=test`); o cenário vem do `code` do callback (`fake-ok`, `fake-revoked`, `fake-missing-scopes`, `fake-not-owner`…). No e2e o estado do fake vive no processo da API: para simular o fornecedor, reescreva a query do callback com `page.route` (ver `tests/acceptance/steps/integracoes.steps.ts`), não tente mexer no fake pelo teste.
- O banco local do compose é o mesmo dos testes: há centenas de tenants e integrações de teste (tokens fake). Scripts manuais contra fornecedores reais devem filtrar pelo tenant certo; o job `jira.webhooks.refresh` do worker do compose (modo real) também tenta renovar webhooks de teste perto do vencimento e os marca `error`.
- Next: constantes exportadas de um módulo `"use client"` chegam ao servidor como referência de cliente (um array vira proxy). Valores compartilhados entre página (servidor) e tela (cliente) vão num arquivo sem a diretiva (ex. `integracoes/connection-results.ts`). O Next tem o próprio `role="alert"` (route announcer): nos testes, filtre `getByRole("alert")` pelo texto.
- Login com a WorkOS real: o início fica no Route Handler `/auth/sign-in` (gravar o cookie do PKCE na renderização de `/login` dá 500). No painel da WorkOS, além do redirect `APP_URL/auth/callback`, configure o Sign-in endpoint `APP_URL/auth/sign-in`; sem ele, o link do convite volta ao callback sem `state` e a AuthKit recusa ("Missing required auth parameter").
- Webhook do Jira (app OAuth) chega com `Authorization: Bearer <JWT>` HS256 assinado com o client secret; claims e headers reais estão no Registro da T27 da feature 002.
- O callback OAuth/instalação só aceita o `state` com o cookie `ip_oauth_binding` (SHA-256 do `state`), gravado pela server action do console com `Path=<caminho do API_URL>/integrations/<provider>/oauth/callback` (`oauthBindingCookiePath` em `@issue-pilot/contracts`). Console e callback precisam estar no mesmo host: no teste manual com fornecedores reais, as voltas do navegador (`JIRA_OAUTH_REDIRECT_URI`, Callback URL do GitHub App) usam `http://localhost:3000/api/...` e o túnel fica só para webhooks (`WEBHOOK_BASE_URL`); com a volta pelo túnel e o console em localhost, o cookie não chega e o resultado é `erro` (abrir o console pelo túnel não resolve no compose, que fixa `APP_URL` em localhost e mantém a sessão da WorkOS lá). Em testes que chamam o callback direto, mande o cookie (`startOAuth`/`oauthCallback` em `apps/api/tests/helpers.ts`; no e2e, `World.connectIntegration`).
- Quem mexe nos ids do webhook do Jira (sincronizar, desconectar, renovar no worker) passa por `withJiraWebhookLock` de `@issue-pilot/integrations` e relê a linha dentro da trava.
- `JiraWebhookHandler.verify` exige `iss` = client id do app e `context.cloudId` (string não vazia) e devolve o `cloudId` em `externalAccountId`; senão `invalid_claims`. Testes que assinam uma entrega do Jira usam `FAKE_WEBHOOK_SECRETS.jira` e `iss: FAKE_JIRA_CLIENT_ID` (fake). A comparação do `cloudId` com o `external_account_id` da integração é da 009.
- Fake de GitHub (`fake-ok`): a instalação nasce com os repositórios fixos de `FAKE_GITHUB_REPOSITORIES` (1001 `acme/payments` e 1004 `acme/checkout` válidos, 1002 `acme/legacy` sem `CLAUDE.md`, 1003 `acme/web` sem "Exemplos de referência"; branch `main`), semeados uma vez por instalação. Para simular um push que corrige o `CLAUDE.md`, use `FAKE_GITHUB_COMMITS.legacyValidClaudeMd` como `after`. Teste da API que precisa de outro estado mexe em `t.integrations.state` (`setFile`, `repositories`); no e2e o fake vive no processo da API.
- `POST /webhooks/github` (feature 003) processa o push na própria API, sem fila: só `push` no branch padrão de repositório vinculado, idempotente por `webhook_deliveries`. A reentrega (mesmo `X-GitHub-Delivery`) de entrega `failed`, ou presa em `received` há mais de 5 minutos, processa de novo (`claimDeliveryForRetry`). O controller fica no módulo `projects` (em `integrations`, criaria um ciclo entre os módulos). A 009 estende o endpoint.
- Webhooks verificam a assinatura sobre o corpo cru: `rawBody: true` no `NestFactory.create` e na app dos testes (`apps/api/tests/helpers.ts`). Sem isso, a verificação falha com 401.
- A sincronização do webhook do Jira vive em `syncJiraWebhook` de `@issue-pilot/integrations` (a API e o worker usam a mesma, com `jiraWebhookUrl`). Ela roda depois do commit e só loga se falhar; o job diário `jira.webhooks.reconcile` (05:30 UTC) corrige a diferença. Como o `jira.webhooks.refresh`, no compose em modo real ele também passa pelas integrações de teste do banco local.
- Lookups sem tenant que usam funções definer (`findGithubInstallation`, `listConnectedJiraIntegrations`, `listJiraWebhooksDueForRefresh`) ficam no `DbClient`, não nos repositórios: rodam fora de `withTenant`.
- `PATCH /projects/{id}` exige `name` (o schema reaproveita o de criação); chave ausente fica como está, `null` remove.
- e2e/aceite: depois de clicar numa ação que chama server action (salvar, vincular), espere o diálogo fechar ou o aviso aparecer antes de navegar. Um `page.goto` logo em seguida corta a action.
- Selos e textos coloridos: verde (`success`) e âmbar (`warning`) sobre branco não passam no contraste do axe em texto pequeno. Ponha a cor na borda, no ícone ou num ponto, e o texto na cor normal.
- Perfis (feature 004) não têm seed: `company_profiles`, `project_profiles` e `repository_profiles` só ganham linha no primeiro `PUT`; sem linha, o `GET` devolve o perfil vazio. Cada `PUT` substitui o perfil inteiro (chave ausente ou texto vazio = nulo).
- Perfil do repositório sobrepõe a stack e os comandos do projeto **por inteiro**: campo em branco no perfil próprio não herda do projeto, e um perfil próprio vazio continua sendo próprio. Só o `DELETE /repositories/{id}/profile` devolve o repositório ao perfil do projeto. Quem precisa dos comandos de um repositório lê o perfil efetivo (`resolveRepositoryProfile` ou `GET /repositories/{id}/profile`), nunca o do projeto direto.
- Permissão cujo escopo vem do corpo ou do recurso gravado (templates de tarefa, perfil do repositório): `@RequirePermission(perm, { anyScope: true })` no controller barra com 403, antes da validação do corpo, quem não tem a permissão em lugar nenhum; o service confere o escopo exato (404 em projeto que o usuário não enxerga, 403 sem a permissão ali). O menu do console tem o mesmo `anyScope` (só Templates de tarefa usa).
- Template de tarefa: um por tipo e escopo (índice `issue_templates_scope_type_key`; o 23505 vira o 409 da spec). `issueType` e `projectId` não mudam no `PUT`; a versão só sobe quando os campos mudam. `GET /issue-templates?projectId=` devolve o efetivo por tipo, e o `projectId` nulo num item quer dizer "herdado do padrão da empresa".
- "Copiar modelo" põe a ajuda e o exemplo em comentários `<!-- ... -->`, e `missingMarkdownSections` (`packages/integrations`) ignora comentários: seção só com comentário conta como vazia. Quem mudar um dos dois lados roda o teste "Copiar modelo × leitura das seções" de `apps/api/tests/issue-templates.test.ts`.
- `ISSUE_TYPES` e `ISSUE_TYPE_LABELS` existem no domínio e em `packages/contracts` (o contrato não depende do domínio); `catalog-parity.test.ts` da API quebra se divergirem.
- O helper de paridade Zod × OpenAPI (`packages/contracts/tests/parity.ts`) não lê `allOf`: schema que entra em teste de paridade é escrito com as propriedades explícitas.
- axe (`label-content-name-mismatch`): o `aria-label` de um botão com texto visível precisa conter esse texto ("Personalizar perfil de acme/web", não "Personalizar o perfil de…").
- e2e com a área de transferência: conceda `clipboard-read` e `clipboard-write` ao contexto e separe as linhas com `/\r?\n/` (no Windows o texto volta com CRLF).
- IA no servidor (feature 005): o SDK da Anthropic só entra em `packages/ai` (regra de lint), que não importa `packages/db`; a API não importa `packages/ai`, só enfileira, e a chave da Claude API fica no worker (a exceção são os embeddings da busca, ADR-0009: ver a armadilha da base de conhecimento). `AI_PROVIDER=fake` só sobe com `NODE_ENV=test`; o fake julga pelos títulos de `FAKE_AI_CONFLICTS`. Recusa do modelo, corte por tamanho ou saída fora do formato viram `AiOutputError` com o consumo junto (`usages`): o consumo de toda chamada respondida é gravado numa transação própria, antes dos achados, mesmo quando o job falha. Cada resposta descartada soma em `rules.consistency_failures`; com `RULE_CONSISTENCY_MAX_FAILURES` (6) a versão sai da varredura até ganhar versão ou ser aprovada. `apps/api` e `apps/web` não importam `@issue-pilot/ai` nem `@issue-pilot/rules` (regra de lint). A exceção é o teste do seed (`apps/api/tests/seed-rules-script.test.ts`), que importa `scripts/dev/seed-rules.ts`: por isso `@issue-pilot/rules` é devDependency da API. Sem ela, o Turborepo não compila o pacote antes do typecheck da API e o CI falha com "Cannot find module" (no local passa se sobrou um `dist/`).
- Filas: `QUEUE_PREFIX` (padrão `bull`) separa as filas no mesmo Redis. O e2e usa `e2e` e sobe o próprio worker (`pnpm test:e2e` compila o worker também); sem prefixo próprio, o worker do compose (modo real) pegaria os jobs dos testes.
- Regras: `rules.scope_id` não tem FK (projeto ou repositório, conforme `scope_type`). Desvincular um repositório trava a linha dele (`findRepository(tx, id, { lock: "update" })`) e, na mesma transação, arquiva as regras ativas dele e recusa as sugeridas (`retireRepositoryRules` + `rule.archived`/`rule.rejected` com `reason: repository_unlinked`); a regra fica com "Repositório desvinculado". Criar ou aprovar regra de repositório trava a linha do repositório em `share` antes de gravar. `Rule` não traz o projeto do repositório: quem precisa do escopo resolvido usa `RuleScope` (API) ou a lista de repositórios do projeto (console).
- Checagem de consistência regra × regra: a API enfileira `rules.consistency.check` **depois** do commit (falha ao enfileirar só loga); a varredura diária `rules.consistency.sweep` (04:30 UTC) reenfileira as regras ativas com `consistency_checked_version` atrás da versão atual. O aviso só aparece na tela ao recarregar; em teste, espere com `expect.poll`/`toPass`, nunca com tempo fixo.
- `rule_versions` e `ai_usage_records` são somente inserção, como `domain_events` (aqui com REVOKE e o trigger `reject_append_only_change`). Mudar o conteúdo de uma regra é sempre `addRuleVersion`; `PATCH /rules/{id}` sem mudança devolve 200 sem versão, evento nem job, e o escopo não muda depois de criada (400).
- Tela Regras: aba, filtros e página vêm da query (`?aba=sugeridas&severidade=&categoria=&status=&pagina=`); o que página e tela compartilham fica em `regras/rule-options.ts` (sem `"use client"`). Regras sugeridas só nascem por `rulesRepo.insertSuggestedRule` (não há rota; a 006 grava).
- axe com o mouse parado num botão primário: o hover (`bg-primary/90`) dá 4,46:1 e o teste falha de forma intermitente. Tire o mouse (`page.mouse.move(0, 0)`) antes de analisar um diálogo logo depois de clicar em "Salvar".
- Base de conhecimento (feature 006), embeddings: a API gera o embedding da consulta de `POST /knowledge/search` (ADR-0009) por `@issue-pilot/knowledge`, que só pode importar `@issue-pilot/ai/embeddings` (regra de lint com teste em `packages/config/tests/boundaries.test.ts`); `apps/api` continua sem importar `@issue-pilot/ai`. `VOYAGE_API_KEY` existe na API e no worker; `ANTHROPIC_API_KEY`, só no worker. O S3 e a extração de PDF (`unpdf` fixado na 1.x: a 3 pede Node 24) também só entram em `packages/knowledge`. `EMBEDDINGS_DIMENSIONS` diferente de 1024 impede a subida (é o tamanho da coluna `knowledge_chunks.embedding`).
- `EMBEDDINGS_PROVIDER=fake` e `STORAGE_PROVIDER=fake` só sobem com `NODE_ENV=test`. O storage fake grava em `STORAGE_FAKE_DIR`: a API grava o arquivo e o worker o lê, então os dois processos precisam da mesma pasta (o `playwright.config.ts` já configura). O embedder fake conta palavras em posições fixas: textos com palavras em comum ficam próximos, e é assim que os testes de busca funcionam. `EMBEDDINGS_FAKE_DELAY_MS` (2 s no e2e) atrasa só os embeddings de documento, para a tela chegar a mostrar "Na fila"/"Indexando"; cada ingestão no e2e leva esse tempo, então espere com `world.waitForIngestion`, nunca com tempo fixo.
- Busca e versões: a busca usa a versão `indexed` mais recente (`knowledge_documents.indexed_version`), não a `current_version`. Versão nova na fila ou que falhou não tira a anterior da busca. Ao indexar, os trechos das versões anteriores são apagados; versão mais antiga que termina depois de uma mais nova fica `indexed` sem trechos. Documento arquivado sai da lista e da busca, e as regras sugeridas pendentes dele são recusadas (`rule.rejected`, `reason: document_archived`). Desvincular um repositório arquiva os documentos de escopo `repository` dele na mesma transação.
- A FK `rules.source_document_version_id` → `knowledge_document_versions` foi criada como `NOT VALID` (havia regras sugeridas de teste sem documento): vale para linhas novas, não para as antigas. `Rule.sourceDocument` vem por LEFT JOIN e pode ser nulo. Teste que cria regra sugerida precisa de documento e versão reais (`seedDocumentVersion` em `apps/api/tests/helpers.ts` e em `tests/support/world.ts`).
- Ingestão: a API grava o arquivo no storage dentro da transação que cria a versão e enfileira `knowledge.ingest` **depois** do commit (falha ao enfileirar só loga). A varredura `knowledge.ingestion.sweep` (a cada 10 minutos, fila `knowledge`) reenfileira versões `pending` há mais de 5 minutos, `processing` há mais de 15 e versões indexadas sem `rules_suggested_at`; o lookup sem tenant é `listKnowledgeVersionsToSweep` no `DbClient` (função definer `knowledge_versions_to_sweep`). Falha passageira devolve a versão a `pending`; só na última tentativa do job ela vira `failed` com o texto genérico. O motivo gravado em `ingestion_error` é sempre um dos textos de `INGESTION_ERROR_MESSAGES` (domínio = contracts, conferido em `catalog-parity.test.ts`), nunca a mensagem do erro.
- Envio de arquivo pelo console: o navegador manda o multipart para o Route Handler `apps/web/app/(console)/base-de-conhecimento/upload/route.ts`, que o repassa em fluxo à API com a sessão do servidor (um arquivo de 20 MB não cabe numa server action). O proxy do Next (`proxy.ts`) guarda o corpo só até 10 MB por padrão e corta o resto sem erro: `experimental.proxyClientMaxBodySize` em `next.config.ts` está em 22 MB e precisa acompanhar `KNOWLEDGE_MAX_FILE_BYTES`. Na API, o limite de tamanho é do `KnowledgeUploadInterceptor` (413 com o texto da spec), o formato é decidido pela extensão e pelo conteúdo (`detectFileKind`, 415), e o nome do arquivo chega do multer em latin1 (é relido como UTF-8).
- Tela Base de conhecimento: filtros e página vêm da query (`?status=&tipo=&escopo=&pagina=`; `escopo` é `empresa` ou o id de um projeto); o que página e tela compartilham fica em `base-de-conhecimento/knowledge-options.ts` (sem `"use client"`). A lista se recarrega a cada 3 s enquanto houver documento na fila ou indexando. Texto de apoio cinza (`text-muted-foreground`) sobre fundo `bg-muted` dá 4,34:1 e falha no axe: sobre esse fundo, use a cor normal.
- Testes de e2e/aceite não têm os tipos do DOM: código que roda na página (`page.evaluate`, `evaluateHandle`) vai como texto. Em scripts de edição, `String.prototype.replace` com texto de substituição trata `$` seguido de crase, `&` ou aspas simples como padrão especial; use `split(...).join(...)` ou uma função.
- Testes × worker do compose: o banco local é o mesmo, e a varredura `knowledge.ingestion.sweep` do worker do compose (modo real) reenfileira versões de **qualquer** tenant. Versão indexada sem `rules_suggested_at` deixada por um teste vira chamada real à Claude API (aconteceu em 2026-12-08: 112 chamadas). Por isso `pnpm test` roda por `scripts/dev/test-with-cleanup.ts` e o Playwright tem `globalSetup`: no fim, `tests/support/retire-test-knowledge.ts` marca as versões dos tenants criados na execução (usa `DATABASE_ADMIN_URL`). Rodar os testes de um pacote direto ou interromper a execução pula a limpeza; nesse caso, pare o worker do compose ou rode `pnpm test` antes de religá-lo. Job novo que varre o banco inteiro e chama fornecedor pago precisa do mesmo cuidado.

## Nunca

- Commitar segredos ou `.env`. Use `.env.example`.
- Fazer deploy em produção ou rodar migração destrutiva sem aprovação humana.
- Desativar ou pular testes para o CI passar.
