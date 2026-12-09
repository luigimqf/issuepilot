# Plano técnico — Feature 008

> Escrito pelo agente a partir de `spec.md` (prompt P4b). Revisado por você antes das tarefas.
>
> Propostas P1 a P7 aprovadas por Luigi em 2026-12-08; estão em "Decisões registradas" da spec.
>
> Plano aprovado por Luigi em 2026-12-08, com o ADR-0011, sem varredura agendada e com a orientação de reduzir o custo de IA sem perder função obrigatória (seção "Custo de IA").

## Resumo da abordagem

As checagens ficam num catálogo puro em `packages/domain` (chave, grupo, bloqueante, prioridade, textos e tela que resolve) e numa função que recebe um retrato da configuração e devolve os itens em ordem. O módulo `config-health` da API monta esse retrato pelos repositórios de `packages/db`, numa transação do tenant, sem chamar fornecedor: usa o que já está gravado (status das integrações, resultado do `CLAUDE.md`, perfis, regras, documentos, templates, achados de consistência). O mesmo serviço expõe `GET /config-health` e a verificação que as features 011 e 013 vão chamar para responder 422 `CONFIG_INCOMPLETE`. O worker ganha a checagem `CLAUDE.md` × regra: lê o arquivo no GitHub, no commit validado, julga com a Claude API e grava `consistency_findings`. O MCP server ganha duas ferramentas (`get_config_health` e `create_claude_md_draft`) e o plugin, o comando `doc` e o template do `CLAUDE.md`; as checagens locais (comandos do perfil e `CLAUDE.md` local) rodam no MCP server, sem executar nada do repositório. No console, a tela Início passa a ser a Saúde da configuração, com seletor de projeto, e mostra o assistente de onboarding ao Tenant Admin enquanto `tenants.onboarding_step` não for `done`.

## Decisões aprovadas (P1 a P7)

| # | Decisão | Efeito no plano |
|---|---|---|
| P1 | Mockups são a primeira tarefa do frontend, com parada para aprovação | `saude-da-configuracao.html` e `onboarding.html`; os textos novos são aprovados junto |
| P2 | `GET /config-health` com `repositoryId` aceita `config_health.read` ou `pipeline.execute` no projeto do repositório; sem ele, exige `config_health.read`. A matriz de papéis não muda | Checagem de permissão no service (o guard não expressa "uma ou outra") |
| P3 | A 008 entrega a verificação reutilizável (422 `CONFIG_INCOMPLETE`); o cenário com `/issue-pilot:spec` fica `@depende-011 @fixme` | `ConfigHealthService.assertNoBlocking` exportado pelo módulo |
| P4 | Console: checagens do tenant e seletor de projeto (`?projeto=<id>`); dentro do projeto, itens de `CLAUDE.md` e perfil por repositório; Tech Lead restrito vê só os projetos dele | Parâmetro `projectId` na rota; `repositoryId`/`repositoryFullName` em `HealthCheck` |
| P5 | Modo `content` não grava nem dispara IA; devolve as seções faltando e `matchesValidated`; coluna `repositories.claude_md_content_sha256` | Coluna nova e campo novo em `ClaudeMdCheck` |
| P6 | Tenants existentes viram `done` na migração; só quem tem `users.manage` vê o assistente, só na tela Início, sem bloquear; etapa concluída ao continuar ou pular | Migração de dados; assistente dentro de `/` |
| P7 | Índice único de `consistency_findings` passa a incluir o repositório | Migração com down |

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. **`GET /config-health`.** Parâmetro novo `projectId` (console). `repositoryId` e `projectId` juntos → 400. Descrição da permissão (P2) e do que cada forma devolve: sem parâmetros, só as checagens do tenant; com `projectId`, as do tenant, do projeto e de cada repositório dele; com `repositoryId`, as do tenant, do projeto e daquele repositório. `pluginVersion` com `maxLength: 32`; sem ele, o item da versão do plugin não aparece. Respostas novas: 400, 403 e 404 (repositório ou projeto que o usuário não enxerga).
2. **`HealthCheck`.** Campos novos, opcionais e anuláveis: `repositoryId` e `repositoryFullName` (item de um repositório). `resolveUrl` passa a ser descrito como endereço absoluto montado com `APP_URL`. Descrição de `status`: `missing` só em item bloqueante.
3. **`HealthReport`.** Descrição: `checks` vem ordenado (bloqueantes pendentes primeiro, depois por `priority`).
4. **`POST /repositories/{repositoryId}/claude-md-check`.** Sai o trecho "até lá, um corpo com esses campos → 400". Com `content` (até 200 000 caracteres; acima disso 400) o servidor não lê o GitHub, não grava e não gera evento; `commitSha` continua opcional e é só devolvido. `x-feature` cita a 008 na descrição, como a 003 fez.
5. **`ClaudeMdCheck`.** Campo novo `matchesValidated` (`boolean | null`): no modo `content`, se o conteúdo enviado é igual ao validado no branch padrão; nulo no modo servidor ou quando o repositório ainda não tem hash gravado. `conflictingRuleVersionIds` passa a ser preenchido (achados abertos `claude_md_rule` do repositório).
6. **`ConfigIncomplete` (422).** Reescrito com as propriedades explícitas, sem `allOf` (o helper de paridade não lê `allOf`). Mensagem fixa: o texto "Bloqueio (CLI)" da spec.
7. **`PATCH /tenant`.** Descrição: `onboardingStep` é a última etapa concluída; `done` encerra o assistente. Sem mudança de schema.
8. **`GET /issues/{issueKey}/context`.** Sem mudança (continua da 011); a descrição cita que o 422 vem da verificação entregue na 008.

### `contracts/modelo-de-dados.md`

1. **`repositories.claude_md_content_sha256`** (`text`, opcional): SHA-256 do conteúdo validado pelo servidor; nulo quando `missing` ou `unknown`. Nunca o conteúdo. **`repositories.claude_md_consistency_sha256`** (`text`, opcional): hash do conteúdo já comparado com todas as regras efetivas; o job do arquivo é pulado quando ele é igual ao hash atual.
2. **`consistency_findings`.** Único passa a ser `(tenant_id, kind, coalesce(repository_id, uuid_nil), rule_version_ids) WHERE resolved_at IS NULL`. `repository_id` sem FK (o repositório é apagado no desvínculo), conferido no service; entra na lista de exceções de "Regras de integridade". Índice `(tenant_id, repository_id) WHERE resolved_at IS NULL`.
3. **`consistency_findings`, seção nova "`CLAUDE.md` × regra (feature 008)":** quando roda, o que compara (regras ativas efetivas do repositório), como resolve (conteúdo novo, `CLAUDE.md` ausente, regra com versão nova ou inativa, repositório desvinculado) e que não há varredura agendada.
4. **`repositories`, "Exclusão":** desvincular resolve os achados abertos `claude_md_rule` do repositório na mesma transação.
5. **`tenants.onboarding_step`:** valores, quem vê o assistente e a marcação `done` dos tenants que existiam antes da 008.
6. **Tabelas novas:** nenhuma. As regras de `tenant_id` + RLS + teste de isolamento não se aplicam a tabela nova nesta feature; as duas tabelas alteradas já têm RLS e teste.

### Outros documentos

- `spec.md`: P1 a P7 em "Decisões registradas"; tabela "Textos da interface" com os textos de cada checagem (mensagem e próximo passo), os do CLI novos e os das telas (aprovados com os mockups).
- `specs/glossario.md`: sem termo novo (`HealthCheck`/`HealthReport` já estão lá).
- `packages/contracts`: `config-health.ts` novo; `projects.ts` (`matchesValidated`, corpo do `claude-md-check`); `common.ts` (resposta `CONFIG_INCOMPLETE`); testes de paridade.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima. Zod de `HealthReport`, `HealthCheck`, query de `GET /config-health`, corpo do `claude-md-check`. Catálogos espelhados para o MCP server: `HEALTH_GROUPS` com rótulos, `HEALTH_STATUS_LABELS`, `CLAUDE_MD_REQUIRED_SECTIONS`, textos fixos do CLI | `contracts/*`, `packages/contracts/src/{config-health,projects,common,cli,index}.ts`, `packages/contracts/tests/config-health-parity.test.ts` |
| Domínio | `config-health/catalog.ts` (uma entrada por checagem: chave, grupo, bloqueante, prioridade, mensagens, caminho da tela), `config-health/evaluate.ts` (`evaluateConfigHealth(snapshot)` puro: retrato → itens ordenados; `hasBlocking`), `config-health/plugin-version.ts` (comparação `x.y.z` sem biblioteca), `identity/onboarding.ts` (`ONBOARDING_STEPS`, `nextOnboardingStep`), jobs da checagem `CLAUDE.md` × regra em `rules/jobs.ts` | `packages/domain/src/config-health/*`, `packages/domain/src/identity/onboarding.ts`, `packages/domain/src/rules/jobs.ts`, `packages/domain/tests/{config-health,onboarding}.test.ts` |
| Banco (migração) | `0013_config_health`: colunas `claude_md_content_sha256` e `claude_md_consistency_sha256`; troca do índice único de `consistency_findings` e índice por repositório; `UPDATE tenants SET onboarding_step = 'done' WHERE onboarding_step IS NULL`. Down: desfaz coluna e índices; a marcação `done` não é revertida (anotado no arquivo) | `packages/db/src/schema/{projects,ai}.ts`, `packages/db/migrations/0013_config_health.sql`, `packages/db/migrations/down/0013_config_health.sql` |
| Banco (repositórios) | `consistencyFindingsRepo`: `insertFinding` aceita `repositoryId` e `claudeMdCommitSha` (alvo do conflito pelo índice novo), `listOpenClaudeMdFindings(tx, repositoryIds)` (com título e versão da regra), `resolveClaudeMdFindings(tx, repositoryId, { ruleId? })`. `repositoriesRepo`: `saveClaudeMdCheck` grava o hash; `listByProjects`; `listForRuleScope(tx, scopeType, scopeId)`. `knowledgeRepo.countFailedDocuments(tx, escopos)`. `rulesRepo.countEffectiveActive` reaproveita `listEffectiveRules`. Nenhuma consulta nova fora de `withTenant` | `packages/db/src/repositories/{consistency-findings,repositories,knowledge,rules}.ts`, `packages/db/src/index.ts` |
| Integrations | Fake de GitHub ganha o repositório fixo 1005 `acme/public-api`, com `CLAUDE.md` válido que contém "rotas de /public não exigem autenticação" (o worker do e2e tem o próprio fake, então o cenário precisa de conteúdo fixo). `missingJiraScopes`/`missingGithubPermissions` a partir de `required-access.ts` | `packages/integrations/src/fake/*`, `packages/integrations/src/required-access.ts` |
| AI | Juiz novo `ClaudeMdRuleJudge` (interface sem fornecedor), prompt `claude-md-consistency/prompt.v1.ts` (o `CLAUDE.md` e as regras como dado delimitado, depois de `redactSecrets`; chaves curtas por regra, como na v2 da 005), adapter da Claude API e fake (`FAKE_AI_CLAUDE_MD_CONFLICTS`: título da regra + trecho do arquivo). `createAiClients` devolve `claudeMdConsistency` | `packages/ai/src/claude-md-consistency/*`, `packages/ai/src/anthropic/claude-md-consistency.ts`, `packages/ai/src/fake/claude-md-judge.ts`, `packages/ai/src/{factory,index}.ts` |
| Rules | `checkClaudeMdConsistency(deps, { tenantId, repositoryId } | { tenantId, ruleId })`: carrega o repositório e as regras ativas efetivas (ou a regra e os repositórios em que ela vale), lê o arquivo pela função injetada, julga em lotes de 50, grava `ai_usage_records` (`consistency_check`) numa transação própria antes dos achados, e troca os achados abertos do repositório (ou da regra) com as regras travadas em `FOR SHARE`. Descarta o veredito se o hash do repositório mudou durante o julgamento. Reduções de custo da seção "Custo de IA" (pular, agrupar por hash, cache do prompt) | `packages/rules/src/claude-md-consistency.ts`, `packages/rules/src/index.ts`, `packages/rules/tests/*` |
| API | Módulo `config-health`: `ConfigHealthController` (`GET /config-health`), `ConfigHealthService` (`report`, `assertNoBlocking`), `snapshot.ts` (monta o retrato numa transação). `ApiError.configIncomplete(checks)` e o `ErrorFilter` com `checks` na resposta. `config.ts`: `pluginMinVersion` (`PLUGIN_MIN_VERSION`, formato conferido na subida). Em `projects`: `ClaudeMdCheckService` grava o hash e resolve os achados quando o arquivo some; modo `content` em `RepositoriesService.checkClaudeMd`; `toClaudeMdCheck` com `conflictingRuleVersionIds`; desvínculo resolve os achados; enfileira a checagem depois do commit (vínculo, revalidação e push) quando o hash muda. `infra/queues.ts`: `BullClaudeMdConsistencyQueue` | `apps/api/src/modules/config-health/*`, `apps/api/src/modules/projects/{claude-md-check.service,repositories.service,repositories.controller,github-webhooks.service,mappers}.ts`, `apps/api/src/common/errors/*`, `apps/api/src/infra/{queues,tokens,infra.module}.ts`, `apps/api/src/config.ts` |
| Worker | Job `claude_md.consistency.check` na fila `rules`, em duas formas: `{ tenantId, repositoryId }` (arquivo mudou; espera de 60 s) e `{ tenantId, ruleId }` (regra mudou). Lê o arquivo com o `GitProvider` da instalação do tenant, no `claude_md_commit_sha`, e chama `checkClaudeMdConsistency`. `processRuleConsistencyCheck`, quando confere uma versão, enfileira um job para a regra. Sem job agendado novo | `apps/worker/src/rules/claude-md-consistency.ts`, `apps/worker/src/rules/consistency.ts`, `apps/worker/src/{queues,main}.ts` |
| MCP server | `tools/health.ts`: `get_config_health` (`read`) e `create_claude_md_draft` (`read`; grava o arquivo só se ele não existir, na raiz de `projectDir`, e confere as seções pelo modo `content`). `local-checks.ts`: executável do primeiro termo de cada comando do perfil efetivo procurado no `PATH` (com `PATHEXT` no Windows), sem executar nada; leitura do `CLAUDE.md` local. `messages.ts`: textos novos e `CONFIG_INCOMPLETE` em `BY_CODE`. `config.ts`: `MCP_PLUGIN_VERSION_OVERRIDE`, aceito só com `NODE_ENV=test`. Versão `0.2.0` | `apps/mcp-server/src/{tools/health,local-checks,messages,config,server,version}.ts`, `apps/mcp-server/tests/*` |
| Plugin | `commands/doc.md`, `templates/CLAUDE.md.template` (as 6 seções, com orientação em comentário), `plugin.json` na `0.2.0`, `README.md` | `plugin/**` |
| Web | Mockups primeiro (P1). `/` vira a Saúde da configuração para quem tem `config_health.read` (os outros papéis continuam com a saudação): grupos, selo de status, próximo passo, "Resolver", seletor de projeto pela query. Assistente de onboarding na mesma página para quem tem `users.manage` enquanto a etapa não for `done`: cinco etapas, cada uma com o atalho para a tela e "Continuar"/"Pular" por server action (`PATCH /tenant`). O que página e tela compartilham fica em arquivo sem `"use client"` | `design/telas/{saude-da-configuracao,onboarding}.html`, `apps/web/app/(console)/page.tsx`, `apps/web/app/(console)/inicio/{health-screen,health-options,onboarding-wizard,actions}.ts(x)`, `apps/web/lib/api.ts` |
| Testes e2e | `CliSession` aceita `PATH` e variáveis extras; `World` ganha `configureHealthyProject` e leitura de `consistency_findings`; `retire-test-ai-work.ts` não muda (não há varredura nova) | `tests/support/{world,mcp-client}.ts`, `tests/acceptance/*`, `tests/e2e/*` |
| Infra / configuração | `PLUGIN_MIN_VERSION` passa a ser lida pela API (já está no `.env.example`); entra na `api` do compose e no `playwright.config.ts`. `MCP_PLUGIN_VERSION_OVERRIDE` documentada como só de teste | `.env.example`, `docker-compose.yml`, `playwright.config.ts` |

### Fronteiras de import

- `packages/domain` recebe o retrato pronto e devolve os itens: sem I/O, sem fornecedor. Escopos exigidos do Jira e do GitHub ficam em `packages/integrations`; a API calcula os que faltam e passa o resultado.
- A API não importa `@issue-pilot/ai` nem `@issue-pilot/rules`: só enfileira. O juiz e a gravação dos achados ficam no worker.
- `packages/rules` não importa `packages/integrations`: a leitura do `CLAUDE.md` chega como função.
- O MCP server só importa `@issue-pilot/contracts`: rótulos, seções e textos fixos vêm de lá, com paridade conferida em `catalog-parity.test.ts`.
- `apps/web` só chama a API; nenhuma checagem é refeita na tela.

### Catálogo das checagens

`B` = bloqueante (pendente aparece como "faltando"); as demais são "aviso". A ordem da tabela é a prioridade.

| Grupo | Chave | B | Pendente quando | Resolver |
|---|---|---|---|---|
| Autenticação e vínculo | `auth.logged_in` | B | sem token (só no plugin) | — |
| | `auth.tenant_active` | B | `TENANT_SUSPENDED` (só no plugin; a API não responde a tenant suspenso) | — |
| | `auth.repository_linked` | B | remote local sem vínculo (só no plugin) | Projetos |
| Ambiente do plugin | `plugin.version` | B | `pluginVersion` abaixo de `PLUGIN_MIN_VERSION` | — |
| | `plugin.mcp_server` | | sempre ok quando a ferramenta responde (só no plugin) | — |
| Integrações | `integrations.issue_tracker_connected` | B | sem integração ou `disconnected` | Integrações |
| | `integrations.git_connected` | B | idem | Integrações |
| | `integrations.issue_tracker_credentials`, `integrations.git_credentials` | | `status = error` | Integrações |
| | `integrations.issue_tracker_scopes`, `integrations.git_scopes` | | falta escopo ou permissão exigida | Integrações |
| | `integrations.status_mapping` | | padrão do tenant sem os 12 estados | Mapeamento de status |
| `CLAUDE.md` do projeto | `claude_md.present` | B | `missing` ou `unknown` | Projetos |
| | `claude_md.sections` | B | `invalid` (cita as seções) | Projetos |
| | `claude_md.rule_conflicts` | | achado aberto `claude_md_rule` (cita regra e versão) | Regras |
| | `claude_md.local_matches` | | arquivo local diferente do validado (só no plugin) | — |
| Perfil do projeto | `project_profile.test_command` | B | perfil efetivo do repositório sem comando de teste | Projetos |
| | `project_profile.stack`, `.lint_command`, `.build_command` | | campo vazio no perfil efetivo | Projetos |
| | `project_profile.conventions` | | falta branch, commit ou PR no perfil do projeto | Projetos |
| | `project_profile.commands_executable` | | executável não encontrado (só no plugin) | — |
| Regras e conhecimento | `rules.active` | | nenhuma regra ativa no escopo | Regras |
| | `rules.conflicts` | | achado aberto `rule_rule` entre regras do escopo | Regras |
| | `knowledge.ingestion` | | documento não arquivado com a versão atual `failed` | Base de conhecimento |
| Templates de tarefa | `issue_templates.types` | | tipo sem template efetivo (cita os tipos) | Templates de tarefa |
| | `issue_templates.definition_of_ready` | | nenhum critério na DoR e nenhum campo obrigatório nos templates | Perfil da empresa |

As chaves "só no plugin" e suas prioridades ficam em `packages/contracts`; o MCP server as junta ao relatório da API e reordena.

### Fluxo do `/issue-pilot:doc`

1. `get_config_health` passa pela verificação comum (`read`). Sem login, a resposta é o texto de sempre da 007.
2. Sem repositório vinculado: relatório só com os itens locais (`auth.repository_linked` faltando), sem chamar `GET /config-health` (o dev não tem `config_health.read`).
3. Com repositório: `GET /config-health?repositoryId=&pluginVersion=`, `GET /repositories/{id}/profile` (perfil efetivo) e, se houver `CLAUDE.md` local, `POST .../claude-md-check` com `content`.
4. Saída: itens agrupados, na ordem de prioridade, cada pendência com o próximo passo. Tudo ok → "Tudo pronto. Rode /issue-pilot:list para ver suas tarefas.". `CLAUDE.md` ausente no servidor e na pasta → a oferta do rascunho.
5. Aceita a oferta: o comando manda o Claude Code ler o repositório, preencher o template e chamar `create_claude_md_draft` com o conteúdo. A ferramenta grava o arquivo, não roda `git` e devolve "Rascunho criado em CLAUDE.md. Peça ao Tech Lead para revisar e fazer o commit.".

### Fluxo da checagem `CLAUDE.md` × regra

- **Arquivo mudou** (vínculo, revalidação, push): a API grava status, commit e hash; se o hash mudou e o arquivo existe, enfileira `{ tenantId, repositoryId }` depois do commit. Se o arquivo sumiu, resolve os achados na mesma transação.
- **Regra mudou** (versão nova ou aprovação): a 005 já resolve os achados que citam a versão antiga e enfileira `rules.consistency.check`; ao conferir, o worker enfileira `{ tenantId, ruleId }`, que cobre os repositórios em que a regra vale.
- **Regra arquivada ou repositório desvinculado:** só resolução, sem IA.
- O id do job é por repositório e hash (ou por regra e versão): a repetição é ignorada.

### Custo de IA

A função obrigatória é: todo par (`CLAUDE.md` atual, versão atual de regra efetiva) é comparado uma vez. O que o plano corta é a chamada repetida ou vazia:

1. **Nada a comparar, nenhuma chamada.** Repositório sem arquivo, sem regra ativa efetiva, ou com `claude_md_consistency_sha256` igual ao hash atual é pulado antes do modelo. Push que não toca o `CLAUDE.md` não enfileira (o hash não muda).
2. **Um job por regra, não por repositório.** Quando uma regra ganha versão, o job `{ tenantId, ruleId }` agrupa os repositórios em que ela vale pelo hash do arquivo e faz uma chamada por conteúdo distinto; o veredito vale para todos os repositórios do grupo. Vinte repositórios com o mesmo `CLAUDE.md` custam uma chamada.
3. **Mesmo agrupamento no job do arquivo.** Se outro repositório do tenant já foi comparado com o mesmo hash e o mesmo conjunto de versões de regra, os achados são copiados, sem chamada.
4. **Espera de 60 s no job do arquivo.** Vários pushes seguidos viram um job só (o id é por repositório enquanto o job espera; o hash é lido na hora de processar).
5. **Cache do prompt.** Com mais de 50 regras (mais de um lote), o bloco do `CLAUDE.md` vai marcado para o cache de prompt da Claude API, e os lotes seguintes pagam a leitura em cache. A forma exata é conferida na documentação da API na tarefa do adapter, não de memória.
6. **Saída curta.** A resposta estruturada só traz a chave da regra e uma explicação de até duas frases, com teto de tokens de saída.
7. **Regra `info` também é comparada.** Deixá-la de fora economizaria, mas a spec não distingue severidade no conflito; fica como está.

O consumo de cada chamada continua em `ai_usage_records` (`consistency_check`), o que permite medir o efeito no roteiro manual.

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 003 (spec e contrato) | Modo `content` do `claude-md-check` | P5 |
| 003 (spec, "Não inclui") | Conflito `CLAUDE.md` × regra e geração assistida | Worker + `create_claude_md_draft` e `doc.md` |
| 004 (plano) | A saúde lê o perfil **efetivo** do repositório, nunca o do projeto direto | `resolveRepositoryProfile` no retrato; o plugin lê `GET /repositories/{id}/profile` |
| 004 (plano) | "Tipo sem template" depois de remover o padrão do tenant | `issue_templates.types` usa o efetivo por tipo |
| 004 (spec) | Checar se os comandos são executáveis, no plugin | `project_profile.commands_executable` |
| PRD RF-007 | Cenário "Comando de teste ausente" (não está em nenhum `.feature`) | Entra em `RF-012` |
| PRD RF-008 | Cenário "Tipo sem template" (idem) | Entra em `RF-012` |
| 005 (nota "Deixado pronto") | `consistency_findings` com as colunas de `claude_md_rule`; `listOpenFindingsForRules` | Colunas passam a ser gravadas; P7 corrige o índice; `rules.conflicts` lê os achados `rule_rule` |
| 005 (armadilha) | Job novo que chama fornecedor pago precisa de cuidado com os dados de teste | Sem varredura; job só por evento; ver Riscos |
| 006 (nota "Deixado pronto") | Documentos com falha de ingestão | `knowledge.ingestion` por consulta própria no repositório de dados |
| 007 (nota "Deixado pronto") | Verificação comum, `GET /repositories/resolve`, `pluginVersion`, `PLUGIN_MIN_VERSION` sem leitor | Ferramentas novas em `tools/`; a API passa a ler a variável |
| 007 (armadilha) | Código de erro que o dev precisa distinguir entra na API e em `messages.ts` | `CONFIG_INCOMPLETE` nos dois |
| 009 (spec) | "Mapeamento de status desatualizado" na saúde | Não é da 008: o catálogo aceita checagem nova sem mudar o serviço; nota "Deixado pronto pela 008" na spec da 009 |
| 010, 011, 013 (specs) | `blockingHealthChecks` em `IssueStatus`; 422 em `context`; bloqueio de `spec` e `dev` | `assertNoBlocking` e `report` exportados; nota nas specs no fechamento |
| `design/README.md` | "Saúde da configuração" e "Onboarding" estão "a fazer" | Mockups (P1); README atualizado no fechamento |
| Esqueleto | `ConfigHealthModule` vazio; `page.tsx` com "chega com a feature 008" | Preenchidos aqui |

## Estratégia de testes

Cada teste é escrito antes e precisa falhar pelo motivo esperado.

**Aceite — `tests/acceptance/RF-012-saude-da-configuracao.feature` e `RF-013-onboarding.feature`, com `steps/saude.steps.ts` e `steps/onboarding.steps.ts`** (CLI pelo MCP server real, por stdio):

| Cenário da spec | Como é testado |
|---|---|
| Tudo configurado | Tenant com integrações `fake-ok`, `acme/payments` vinculado, perfil com comandos cujo executável existe (`node`), uma regra ativa, os 4 templates e DoR; pasta local com o mesmo `CLAUDE.md` do fake. `get_config_health` mostra todos "ok" e a mensagem final |
| Ordem de prioridade | `acme/legacy` (sem `CLAUDE.md`) e sem template de `spike`: o item do `CLAUDE.md` vem antes, cada um com o próximo passo |
| Pendência bloqueante impede spec e dev | `@depende-011 @fixme` (P3) |
| Gerar rascunho do CLAUDE.md | `get_config_health` mostra a oferta; `create_claude_md_draft` com o template preenchido; o arquivo existe com as 6 seções, o `HEAD` não mudou e o arquivo está fora do índice do Git; texto final |
| CLAUDE.md em conflito com regra | Regra blocker criada, `acme/public-api` vinculado; o worker do e2e (IA fake) grava o achado; `expect.poll` até o item aparecer como "aviso" com o título e a versão da regra |
| Comando do perfil não executável | Perfil com `pnpm test`; MCP server iniciado com um `PATH` que só tem o `git`; texto do aviso |
| Plugin incompatível | MCP server com `MCP_PLUGIN_VERSION_OVERRIDE=0.0.1`; texto com a versão mínima, como bloqueante |
| Mesmas checagens no console | Tech Lead abre `/`; as chaves da tela são as de `GET /config-health`; cada pendência tem "Resolver" com o endereço do contrato |
| PO não vê a saúde | `GET /config-health` como PO → 403 `FORBIDDEN` |
| Onboarding no primeiro acesso | Tenant novo; o Tenant Admin abre `/` e vê "Dados da empresa" |
| Retomar onboarding | Conclui duas etapas, sai e volta: abre em "Usuários" |
| RF-007 "Comando de teste ausente" | Perfil sem comando de teste → grupo "Perfil do projeto" como "faltando" |
| RF-008 "Tipo sem template" | Sem template de `spike` → "Templates de tarefa" como "aviso" citando `spike` |

**e2e — `tests/e2e/saude.spec.ts` e `onboarding.spec.ts`:** axe nas duas telas (claro e escuro); seletor de projeto; Tech Lead restrito a um projeto só vê o dele; PO e Developer veem a saudação; quem não tem `users.manage` não vê o assistente; "Pular" e a mensagem de conclusão; tenant que já é `done` não vê o assistente. `home.spec.ts` ajustado.

**API (`apps/api/tests`):**
- `config-health.test.ts`: as três formas da rota; P2 (Tech Lead, Developer com e sem acesso ao projeto, PO, Auditor); `repositoryId` e `projectId` juntos → 400; projeto alheio → 404; cada checagem do catálogo pendente e ok; ordem; `resolveUrl` com `APP_URL`; isolamento entre tenants; `pluginVersion` abaixo, igual e acima do mínimo; `assertNoBlocking` → 422 `CONFIG_INCOMPLETE` com `checks` e a mensagem da spec.
- `repositories.test.ts`: modo `content` (não grava, não gera evento, não chama o GitHub, `matchesValidated` verdadeiro, falso e nulo, limite de tamanho); hash gravado; `conflictingRuleVersionIds`; desvínculo resolve os achados.
- `github-webhooks.test.ts` e `claude-md-queue.test.ts`: enfileira só quando o hash muda; arquivo removido resolve os achados; falha ao enfileirar só loga.
- `me-tenant-roles.test.ts`: `onboardingStep` por etapa, `done`, evento `tenant.settings_updated`.
- `catalog-parity.test.ts`: grupos, rótulos, seções do `CLAUDE.md` e chaves locais iguais entre domínio e contracts.

**Worker e rules:** `checkClaudeMdConsistency` com o juiz fake (grava, troca, descarta veredito de conteúdo que mudou, consumo gravado mesmo com resposta descartada, `ruleId` só mexe nos achados daquela regra, repositório sem arquivo ou desvinculado é pulado); o encadeamento a partir de `rules.consistency.check`; dados do job inválidos.

**Banco (`packages/db/tests`):** `consistency-repo.test.ts` (dois repositórios com a mesma versão de regra, repetição barrada no mesmo repositório, resolução por repositório e por regra); migração `0013` aplicada, revertida e aplicada de novo, com a marcação `done` conferida; `isolation.test.ts` continua passando (sem tabela nova).

**Contrato:** `config-health-parity.test.ts`, `projects-parity.test.ts` e `pnpm contract:check`.

**Unidade:**
- Domínio: cada regra do catálogo; ordenação; `hasBlocking`; comparação de versão (formato inválido conta como abaixo do mínimo); etapas do onboarding.
- AI: prompt (conteúdo delimitado, tag de fechamento neutralizada, segredos mascarados, chave curta → versão da regra); fake.
- MCP server: `get_config_health` com `fetch` simulado (sem login, sem vínculo, tudo ok, oferta do rascunho, bloqueante primeiro); busca do executável no `PATH` (com e sem `PATHEXT`, comando com aspas e com variável na frente); `create_claude_md_draft` (não sobrescreve, não sai de `projectDir`, não chama `git`); `plugin.test.ts` (versão, template com as 6 seções, `doc.md` com as ferramentas permitidas).

**Manual (roteiro no fechamento):** `/issue-pilot:doc` no Claude Code de verdade, com a geração do rascunho pelo modelo; push real que muda o `CLAUDE.md` e gera um achado com a Claude API.

## Riscos e decisões

- **Dependências novas:** nenhuma. Comparação de versão e busca no `PATH` são poucas linhas; `semver` e `which` não entram.
- **ADR-0011 (aprovado): o `CLAUDE.md` do cliente no servidor.** A constituição diz que o código-fonte do cliente não vai ao backend. O `CLAUDE.md` já é lido do GitHub desde a 003; a 008 passa a enviá-lo à Claude API (previsto no ADR-0007) e a recebê-lo do plugin no modo `content`, sem gravar. O ADR registra que esse arquivo é configuração, não código, o limite de tamanho, a varredura de segredos e que nada dele é persistido além do hash.
- **Custo de IA (aprovado: sem varredura, com as reduções da seção "Custo de IA").** Os testes da API usam fila simulada e o e2e tem fila e IA próprias, então o worker do compose (modo real) não recebe nada dos testes. Uma checagem perdida (Redis fora, três tentativas falhas) só roda de novo no próximo push, na próxima versão da regra ou em "Revalidar" com conteúdo diferente. O agrupamento por hash copia um veredito entre repositórios: o teste cobre que só vale com o mesmo conteúdo e as mesmas versões de regra.
- **Migração de dados em `tenants`.** `FORCE ROW LEVEL SECURITY` vale para o migrator, e a policy de `tenants` exige `app.tenant_id`: um `UPDATE` simples não alteraria nenhuma linha. A migração precisa desligar o `FORCE` da tabela, atualizar e religar, na mesma transação. O teste da migração confere a contagem. A marcação não é revertida no down.
- **Modo `content` e a regra "nunca confie no plugin".** O resultado não é gravado e não entra em nenhuma decisão do servidor; serve só para o dev ver a diferença. O bloqueio de `spec` e `dev` continua olhando o que o servidor validou no branch padrão.
- **Comandos do perfil são dado do tenant.** O `/issue-pilot:doc` não os executa: só procura o executável. "Executável" quer dizer "encontrado no `PATH`", não "o comando termina com sucesso". Comando que começa com variável de ambiente (`CI=1 pnpm test`) ou é composto (`a && b`) tem só o primeiro executável conferido.
- **`create_claude_md_draft` grava arquivo.** É a primeira ferramenta do MCP server que escreve no disco do dev. Limites: só `CLAUDE.md` na raiz de `projectDir`, só se não existir, tamanho máximo, sem `git`. O conteúdo vem do modelo do dev; a ferramenta recusa o que não tiver as 6 seções.
- **Geração do rascunho não é testável de ponta a ponta no CI.** O teste cobre a oferta, o template e a gravação; a qualidade do que o modelo escreve fica no roteiro manual.
- **Teste do `PATH`.** O cenário "sem pnpm" depende de montar um `PATH` só com o `git`. No Windows o `git.exe` fica numa pasta própria; no CI (Linux) ele divide `/usr/bin` com outros binários, então o step cria uma pasta temporária com um atalho para o `git`. Se o atalho não funcionar no Windows sem privilégio, o step usa a pasta do Git direto.
- **Fake de GitHub em dois processos.** O worker do e2e tem o próprio fake, com os repositórios fixos; por isso o cenário de conflito usa o repositório fixo novo (1005) e não um arquivo alterado pelo teste. Os testes que contam os repositórios disponíveis do fake precisam ser revistos.
- **Sessão em cache no MCP server.** Vínculo feito no console aparece no `/issue-pilot:doc` em até 1 minuto (`SESSION_CACHE_MS`, 007). Não mudo isso.
- **Onboarding nos testes existentes.** Todo tenant criado pelos testes nasce sem etapa, e o Tenant Admin que abrir `/` verá o assistente. Como ele não bloqueia e só aparece em `/`, os testes que vão direto a uma tela não mudam; `home.spec.ts` muda.
- **Versão do plugin.** Sobe para `0.2.0` (comando e ferramentas novos); `PLUGIN_MIN_VERSION` continua `0.1.0`.
- **Margens da spec que o plano fecha sem pergunta** (diga se discorda de alguma):
  - "Tipo usado" = os 4 tipos (não há tarefas antes da 009/010 para saber quais são usados).
  - "DoR configurada" = há critério na DoR da empresa ou algum campo obrigatório nos templates.
  - "Tokens válidos" e "escopos" usam o que está gravado na integração; a saúde não chama Jira nem GitHub.
  - `CLAUDE.md` com status `unknown` conta como faltando, com o próximo passo "Revalidar".
  - Typecheck vazio não gera aviso (o modelo de dados só pede teste, lint e build).
  - O assistente não tem formulário próprio: cada etapa leva à tela que já existe.
  - Não há evento de domínio para achado de consistência (a 005 também não grava).

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (um único serviço `config-health` na API; plugin só pelo MCP server; IA do servidor só no worker, por `packages/ai`)
- [x] Contrato atualizado antes do código (8 itens do OpenAPI e 6 do modelo de dados na Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; variáveis novas no `.env.example`
- [x] Nenhuma tabela nova; as alteradas mantêm `tenant_id`, RLS e teste de isolamento; migração com down
- [x] Conteúdo do tenant (`CLAUDE.md`, regras, comandos do perfil) tratado como dado: delimitado para o modelo, com varredura de segredos, e nunca executado
