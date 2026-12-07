# Plano técnico — Feature 005

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-06, com as respostas Q1 a Q7 do mesmo dia). Plano aprovado por Luigi em 2026-12-06.

## Resumo da abordagem

A feature cria quatro tabelas (`rules`, `rule_versions`, `consistency_findings`, `ai_usage_records`) e implementa os seis endpoints de regras que o contrato já lista. `rules` guarda o estado atual e `rule_versions` os retratos imutáveis: criar grava a versão 1 já ativa, editar grava a versão seguinte, e aprovar, recusar e arquivar só mudam o status. O ciclo de vida e a regra "quais regras valem para um repositório" são funções puras do domínio. Depois do commit de uma versão nova (ou de uma aprovação), a API enfileira um job; o worker compara a regra com as outras ativas que podem valer junto com ela, usando a Claude API atrás de uma interface de `packages/ai`, e grava os conflitos em `consistency_findings` e o consumo em `ai_usage_records`. A tela **Regras** mostra a lista com filtros, o formulário, o histórico e a fila de sugeridas, com o aviso de conflito vindo da própria resposta de `GET /rules`. É a primeira feature com IA no servidor e a primeira em que a API enfileira trabalho para o worker.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `Rule` (schema), campos novos:
   - `conflicts` (obrigatório, lista de `RuleConsistencyWarning`; vazia quando não há achado aberto);
   - `scopeName` (texto ou nulo): nome do projeto ou `owner/nome` do repositório; nulo no escopo `tenant` e em repositório desvinculado;
   - `approvedBy`, `approvedByName`, `approvedAt` (nulos enquanto não aprovada; na regra criada pelo console ficam nulos);
   - `createdAt`, `updatedAt`;
   - `currentVersionId` passa a obrigatório.
2. `RuleConsistencyWarning` (schema novo): `findingId`, `ruleId`, `ruleTitle`, `ruleVersion` (a versão citada no achado, o `{n}` do aviso), `explanation`, `createdAt`. Todos obrigatórios, escritos com propriedades explícitas (o helper de paridade não lê `allOf`).
3. `RuleVersion` (schema): `createdByName` (texto ou nulo), para o histórico mostrar o autor.
4. `RuleInput` (schema): a descrição diz que `scopeId` é obrigatório nos escopos `project` e `repository` e nulo no `tenant`; título e descrição são aparados.
5. `GET /rules`:
   - a descrição diz quem lê (qualquer usuário do tenant lê as regras de tenant; quem enxerga o projeto lê as dele e as dos repositórios dele) e que a lista só traz o que o usuário pode ler;
   - sem `status`, vêm todos os status; a contagem da aba "Sugeridas pela IA ({n})" é o `meta.total` da consulta com `status=suggested`;
   - `effectiveForRepositoryId`: devolve as ativas de tenant, do projeto do repositório e do repositório, sem paginação parcial de escopo; combinado com `status` diferente de `active` → 400;
   - `conflicts` só traz avisos cuja outra regra o usuário pode ler;
   - respostas novas: `400` (parâmetro inválido) e `404` (repositório de `effectiveForRepositoryId` inexistente ou sem acesso).
6. `POST /rules`:
   - resposta nova `404` (projeto ou repositório do corpo inexistente ou sem acesso);
   - a descrição traz os textos de validação ("Informe o título da regra.", "Escolha o projeto em que a regra vale.") e a permissão por escopo: `rules.manage` no tenant inteiro para qualquer regra; restrito a um projeto, só regras desse projeto e dos repositórios dele;
   - projeto arquivado é aceito; a criação enfileira a checagem de consistência.
7. `GET /rules/{ruleId}`: a descrição diz que a leitura segue a visibilidade do item 5 (sem acesso → 404).
8. `PATCH /rules/{ruleId}`:
   - a descrição diz que `scopeType` e `scopeId` não mudam (valor diferente do gravado → 400), que só regra `active` é editada, que salvar sem mudança responde 200 sem versão nova nem evento, e que a permissão segue o escopo gravado;
   - resposta nova `409` (regra que não está `active`).
9. `POST /rules/{ruleId}/decision`: a descrição lista as transições (`approve` e `reject` só em `suggested`; `archive` só em `active`; as demais → 409), diz que `approve` registra o aprovador e enfileira a checagem de consistência, e que a permissão segue o escopo gravado.
10. `GET /rules/{ruleId}/versions`: a descrição diz que as versões vêm da mais nova para a mais antiga e continuam consultáveis em regra arquivada ou recusada.
11. `DELETE /repositories/{repositoryId}` (`unlinkRepository`): a descrição passa a dizer que o desvínculo arquiva as regras de escopo `repository` daquele repositório.

### `contracts/modelo-de-dados.md`

1. `rules`:
   - `scope_id` não tem FK (o repositório é apagado no desvínculo e a regra fica); a existência é conferida no service, dentro de `withTenant`. `CHECK`: `scope_id` nulo se, e só se, `scope_type = 'tenant'`. A exceção entra em "Regras de integridade entre entidades", que hoje diz que toda FK é composta com `tenant_id`.
   - `source_document_version_id`: sem FK nesta feature; a FK chega com a tabela da 006.
   - coluna nova `consistency_checked_version` (int, nulo): última versão que o job de consistência conferiu; é o que permite ao job diário reprocessar o que ficou sem checagem.
   - FK `(tenant_id, approved_by)` → `users`.
   - regras: escopo imutável; `PATCH` só em `active`; `current_version` sobe no próprio `UPDATE`.
   - "Quem pode ler/escrever", como no item 5 e no item 6 do OpenAPI.
   - "Exclusão": além do arquivamento manual, o desvínculo do repositório arquiva as regras dele.
2. `rule_versions`: único `(tenant_id, rule_id, version)`; FK `(tenant_id, rule_id)` → `rules` e `(tenant_id, created_by)` → `users`; somente inserção garantida no banco (`REVOKE UPDATE, DELETE` do `app_user` e trigger, como `domain_events`).
3. `consistency_findings`:
   - `rule_version_ids` gravado em ordem, para o índice único parcial `(tenant_id, kind, rule_version_ids) WHERE resolved_at IS NULL` barrar achado aberto repetido;
   - regra de cálculo: roda quando uma regra ativa ganha versão e quando uma sugerida é aprovada; compara só com regras ativas que podem valer juntas para um mesmo repositório;
   - regra de resolução: quando uma das regras ganha versão ou deixa de estar ativa, os achados abertos que citam versões dela recebem `resolved_at` na mesma transação; se o conflito continuar, o job grava um achado novo com a versão nova;
   - `repository_id` e `claude_md_commit_sha` nascem agora e ficam nulos até a 008.
4. `ai_usage_records`: `issue_id` sem FK até a tabela `issues` existir (009/010); somente inserção garantida no banco.
5. `DomainEvent` (exemplos de `event_type`): `rule.approved`, `rule.rejected`, `rule.archived`. `rule.version_created` preenche `rule_version_ids` e, em regra de projeto ou repositório, `project_id`.
6. `Repository` ("Exclusão"): o desvínculo arquiva as regras de escopo `repository`.
7. Enums: `scope_type`, `rule_category`, `rule_severity`, `rule_status`, `ai_operation` e `consistency_kind` estão na tabela de enums, mas ainda não existem no banco; nascem na migração desta feature.
8. "Dados iniciais": as regras de exemplo passam a ser gravadas pelo comando `pnpm db:seed:rules --tenant <slug>` num tenant existente; o seed local completo continua sem dono.

### `packages/contracts` (Zod espelhando o OpenAPI)

- `src/rules.ts`, novo: `RULE_STATUSES`, `RULE_SEVERITIES`, `RULE_CATEGORIES`, `SCOPE_TYPES` e os rótulos (`RULE_SEVERITY_LABELS`, `RULE_CATEGORY_LABELS`); `ruleInputSchema` (apara, exige `scopeId` conforme o escopo, com as mensagens da spec); `ruleSchema`, `ruleConsistencyWarningSchema`, `ruleVersionSchema`, `ruleListSchema`, `ruleVersionListSchema`, `listRulesQuerySchema`, `ruleDecisionSchema`; `RULE_MESSAGES` (textos da tabela da spec, com `conflictWarning(título, versão)`).
- `src/index.ts`: exporta o arquivo.
- `tests/rules-parity.test.ts`: paridade Zod × OpenAPI dos seis endpoints e dos schemas.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/rules.ts`, `src/index.ts`, `tests/rules-parity.test.ts` |
| Domínio | Catálogos (`RULE_STATUSES`, severidades, categorias, escopos) com os rótulos. `decideRule(status, action)` → novo status ou erro de transição (o ciclo do glossário). `canEditRule(status)`. `ruleContentChanged(a, b)`. `ruleAppliesToRepository(rule, { projectId, repositoryId })` e `rulesCanApplyTogether(a, b, projectOfRepository)` (base do efetivo e do conjunto comparado). `canManageRuleScope` e `canReadRuleScope` sobre as permissões efetivas, com `projectsVisibleTo`. Tipos `RuleEventType` e construtores dos quatro eventos; `NewDomainEvent` ganha `ruleVersionIds` | `packages/domain/src/rules/rule.ts`, `rules/scope.ts`, `rules/events.ts` (novos), `events/domain-event.ts`, `index.ts` |
| Banco (migração) | `0007_rules`: os seis enums; as quatro tabelas com `tenant_id`, FKs compostas, `CHECK` do escopo, únicos e índices (`rules` por `(tenant_id, status)` e `(tenant_id, scope_type, scope_id)`; `ai_usage_records` pelos dois índices do modelo); RLS `ENABLE` + `FORCE` e policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid` nas quatro; grants para `app_user` (sem `UPDATE`/`DELETE` em `rule_versions` e `ai_usage_records`) e triggers de somente inserção. Parte manual depois de `--> statement-breakpoint`. Down em `migrations/down/0007_rules.sql` | `packages/db/src/schema/rules.ts`, `schema/ai.ts` (novos), `schema/index.ts`, `schema/events.ts` (se `rule_version_ids` ainda não estiver mapeada), `migrations/0007_rules.sql`, `migrations/down/0007_rules.sql` |
| Banco (repositórios) | `rulesRepo`: `listRules` (filtros, visibilidade, paginação), `listEffectiveRules(tx, repositoryId)`, `findRule`, `insertRule` (regra + versão 1), `insertSuggestedRule` (para os testes e para a 006), `addRuleVersion` (`current_version + 1` no `UPDATE`, depois o `INSERT`), `setRuleStatus`, `archiveRepositoryRules`, `listRuleVersions`, `markConsistencyChecked`, `listRulesPendingConsistency`. `consistencyFindingsRepo`: `insertFinding`, `resolveFindingsForRule`, `listOpenFindingsForRules`. `aiUsageRepo`: `insertAiUsage`. `eventsRepo` grava `rule_version_ids`. Lookup sem tenant para o job diário (`listTenantsWithPendingConsistency`, função definer) no `DbClient` | `packages/db/src/repositories/rules.ts`, `consistency-findings.ts`, `ai-usage.ts` (novos), `repositories/events.ts`, `client.ts`, `index.ts` |
| IA (`packages/ai`) | Interface `RuleConsistencyJudge`: recebe a regra e as candidatas e devolve os conflitos (`ruleVersionId`, `explanation`) e o consumo (`provider`, `model`, tokens). Adapter da Claude API com saída estruturada, modelo de `ANTHROPIC_MODEL` e prompt versionado em arquivo; o texto das regras vai delimitado como dado, fora do prompt de sistema. `redactSecrets(text)` roda antes de montar a chamada. Adapter fake com pares fixos (`FAKE_AI_CONFLICTS`). `createAiClients(env)` recusa `AI_PROVIDER=fake` fora de `NODE_ENV=test`. O pacote não importa `packages/db` | `packages/ai/src/consistency/judge.ts`, `consistency/prompt.v2.ts` (a v1, nunca publicada, citava os ids das versões), `anthropic/rule-consistency.ts`, `fake/judge.ts`, `secrets.ts`, `factory.ts`, `index.ts`, `package.json` |
| Regras (`packages/rules`) | `checkRuleConsistency(deps, { tenantId, ruleId })`: relê a regra, sai se ela não está ativa ou se a versão atual já foi conferida, busca as candidatas (`rulesCanApplyTogether`), chama o juiz em lotes e grava achados, consumo e `consistency_checked_version` numa transação `withTenant`. Idempotente (índice único dos achados abertos). `EXAMPLE_RULES` (as três regras de exemplo) | `packages/rules/src/consistency.ts`, `examples.ts`, `index.ts`, `package.json` |
| Integrations | Nada | — |
| API | Módulo `rules`: `RulesController` (seis rotas; `@RequirePermission("rules.manage", { anyScope: true })` em `POST`, `PATCH` e `decision`) e `RulesService` (visibilidade na leitura, escopo exato na escrita: 404 em projeto ou repositório sem acesso, 403 sem a permissão ali; evento na mesma transação; resolução dos achados abertos na mesma transação). `RuleConsistencyQueue` (interface) com implementação BullMQ no `infra`, chamada depois do commit; falha ao enfileirar só loga. `RepositoriesService.unlink` chama `archiveRepositoryRules` e grava um `rule.archived` por regra | `apps/api/src/modules/rules/rules.controller.ts`, `rules.service.ts`, `mappers.ts`, `rules.module.ts`, `apps/api/src/infra/queues.ts`, `infra.module.ts`, `tokens.ts`, `config.ts`, `modules/projects/repositories.service.ts`, `projects.module.ts`, `apps/api/tests/helpers.ts` (fila fake), `package.json` |
| Worker | Fila `rules` com o job `rules.consistency.check` (3 tentativas com espera crescente; `jobId` pela versão, para não duplicar) e o agendado diário `rules.consistency.sweep` (04:30 UTC), que reenfileira regras ativas com `consistency_checked_version` atrás da versão atual. `WorkerDeps` ganha o juiz de `packages/ai`. Prefixo de fila configurável | `apps/worker/src/rules/consistency.ts`, `queues.ts`, `main.ts`, `package.json` |
| Web | Rota `/regras`: `page.tsx` (servidor), `rules-screen.tsx` (cliente), `actions.ts` e `rule-options.ts` (sem `"use client"`). Abas **Regras** e **Sugeridas pela IA ({n})**; filtros de severidade, categoria e status; formulário em diálogo (escopo com seletor de projeto e de repositório); histórico de versões; Aprovar, Recusar, Arquivar; aviso de conflito em cada regra. Sem `rules.manage` no escopo da regra, só leitura. Menu **Regras** com `anyScope`. O mockup vem antes da tela | `apps/web/app/(console)/regras/*`, `apps/web/lib/menu.ts`, `apps/web/components/app-shell/app-shell.tsx` (ícone), `apps/web/tests/menu.test.ts`, `design/telas/regras.html`, `design/README.md` |
| Scripts | `pnpm db:seed:rules --tenant <slug>`: grava as três regras de exemplo, ativas na versão 1, com evento e ator `system`; não repete regra com o mesmo título; recusa `NODE_ENV=production` | `scripts/dev/seed-rules.ts`, `package.json` |
| Testes e2e | O Playwright sobe também o worker, com os adapters fake e prefixo de fila próprio | `playwright.config.ts`, `tests/support/world.ts` |
| Infra / configuração | Variáveis novas: `AI_PROVIDER` (`anthropic` ou `fake`) e `QUEUE_PREFIX` (padrão `bull`). `ANTHROPIC_API_KEY` e `ANTHROPIC_MODEL` já existem e passam a ser lidas pelo worker | `.env.example`, `docker-compose.yml`, `AGENTS.md` (comando do seed e armadilhas, no fechamento) |

### Fronteiras de import

- `packages/domain` segue sem fornecedor e sem I/O: recebe e devolve dados simples.
- O Drizzle aparece só em `packages/db`. `packages/rules` usa os repositórios e `withTenant`; a API e o worker repassam a transação.
- O SDK da Anthropic aparece só em `packages/ai`. `packages/ai` não importa `packages/db`: devolve o consumo, e quem grava `ai_usage_records` é `packages/rules`, na mesma transação dos achados.
- A API não importa `packages/ai`: ela só enfileira. A chave da Anthropic fica no worker.
- `ISSUE_TYPES` abriu o precedente de catálogo duplicado em domínio e `packages/contracts`; os catálogos de regra seguem o mesmo caminho e entram no `catalog-parity.test.ts`.
- Se as regras de lint de `packages/config/eslint.config.js` ainda não cobrirem `packages/ai` e `packages/rules` (SDK só em `ai`; ORM fora dos dois), elas são acrescentadas.

### Fluxo da checagem de consistência

1. `POST /rules`, `PATCH /rules/{id}` com mudança ou `decision: approve` gravam a regra, o evento e resolvem os achados abertos da regra, numa transação.
2. Depois do commit, a API enfileira `rules.consistency.check` com `{ tenantId, ruleId, version }` (o id do job é por regra e versão). O enfileiramento espera no máximo 2 s pelo Redis e, se falhar, descarta a fila para recriá-la no próximo.
3. O worker roda `checkRuleConsistency`. As candidatas são as regras ativas que podem valer juntas com a regra: de tenant × qualquer uma; de projeto × tenant, o próprio projeto e os repositórios dele; de repositório × tenant, o projeto dele e o próprio repositório.
4. O consumo de toda chamada que respondeu vai para `ai_usage_records` (`operation = consistency_check`) numa transação própria, antes dos achados: vale também para resposta descartada (recusa, corte, formato; o `AiOutputError` leva o consumo) e para lotes já respondidos quando um lote seguinte falha. Com fallback no servidor, uma linha por modelo que respondeu.
5. Resposta descartada soma 1 em `rules.consistency_failures` (migração `0008`); com `RULE_CONSISTENCY_MAX_FAILURES` (6), a versão sai da varredura diária e o worker loga o aviso, até a regra ganhar versão ou ser aprovada. Erro sem resposta (rede, API fora) não conta.
6. Cada conflito vira um `consistency_findings` (`kind = rule_rule`, as duas versões atuais, a explicação), gravado com as linhas das duas regras travadas (`FOR SHARE`): edição ou arquivamento concorrente espera o commit e resolve o achado novo.
7. A tela lê os achados abertos em `Rule.conflicts`. O aviso aparece ao recarregar a lista; não há atualização em tempo real.

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 001 (`RF-001`, "RLS em todas as tabelas de negócio") | Toda tabela nova entra no cenário e no teste de isolamento | As quatro tabelas entram nos exemplos de `RF-001` e em `BUSINESS_TABLES` de `packages/db/tests/isolation.test.ts` |
| 003 (desvínculo com exclusão física) | Regra de repositório ficaria órfã | Q3: arquivada na transação do desvínculo, com `rule.archived` |
| 003 (projeto arquivado) | Não dizia o que vale para regras | Q3: regra de projeto arquivado continua valendo e editável |
| 004 (`anyScope` e escopo vindo do corpo) | Padrão para permissão cujo escopo não está na rota | Q4: `anyScope` no controller e escopo exato no service; menu com `anyScope` |
| ADR-0007 e constituição §5 | Toda chamada de IA grava `ai_usage_records`; varredura de segredos; conteúdo do tenant como dado | `packages/ai` nasce com os três; `ai_usage_records` é criada aqui |
| `design/README.md` | "Regras" está "a fazer" | Mockup criado e aprovado na fase de frontend (Q1); a tabela do README é atualizada |
| 006 (spec, ainda não aprovada) | Grava regras `suggested` com o documento de origem; a fila cita documento e versão | `insertSuggestedRule` pronto; a FK de `source_document_version_id` e o nome do documento em `Rule` ficam para a 006 (Q2) |
| 007 e 011 (specs, ainda não aprovadas) | Ferramenta MCP `get_rules` | `GET /rules?effectiveForRepositoryId=` pronto, com leitura para Developer; a ferramenta em si é da 007 |
| 008 (spec, ainda não aprovada) | Mostra os achados regra × regra na saúde e grava os de `CLAUDE.md` × regra | `consistency_findings` nasce com as colunas dos dois tipos; `listOpenFindingsForRules` e o juiz ficam disponíveis; nenhuma checagem de saúde é implementada aqui |
| 012 (spec, ainda não aprovada) | Validação de conflito com as regras efetivas e a Claude API | `listEffectiveRules`, o cliente de `packages/ai`, `redactSecrets` e `aiUsageRepo` são reaproveitados; nada da 012 é implementado aqui |

Nenhuma feature anterior deixou pendência para a 005 nos Registros dos `tasks.md`.

## Estratégia de testes

Cada teste é escrito antes da implementação e precisa falhar pelo motivo esperado.

- **Aceite, RF-009 (`tests/acceptance/RF-009-regras.feature` + `steps/regras.steps.ts`), um cenário por cenário da spec:**

  | Cenário | Como |
  |---|---|
  | Criar regra blocker | UI, como Tech Lead; confere "Regra criada.", status e versão 1; o evento `rule.version_created` é lido do banco pelo `DbClient` do fixture |
  | Campos obrigatórios | UI: salvar sem título mostra "Informe o título da regra." |
  | Escopo de projeto sem projeto | UI: mostra "Escolha o projeto em que a regra vale." |
  | Editar cria nova versão | UI: muda a severidade, confere a versão 2 e o histórico com as duas versões, autor e data |
  | Regras efetivas para um repositório | API: três regras ativas (tenant, projeto "Pagamentos", repositório `acme/web`) mais uma arquivada, uma recusada e uma sugerida; `GET /rules?effectiveForRepositoryId=` de `acme/payments` |
  | Aprovar regra sugerida | Sugerida inserida por `insertSuggestedRule` com um id de versão de documento; UI, como Tech Lead; confere status, aprovador e `sourceDocumentVersionId` pela API. O nome "politica-lgpd.pdf" só aparece na tela com a 006 |
  | Recusar regra sugerida | UI, como Admin; a regra fica "recusada" e não entra nas efetivas |
  | PO não gerencia regras | API: `POST /rules` → 403 `FORBIDDEN` |
  | Regras em conflito | UI com o juiz fake e o worker no ar: salva as duas regras do cenário e recarrega até as duas mostrarem o aviso com título, versão e explicação |
  | Arquivar regra | UI: arquiva; some das efetivas (API) e o histórico continua abrindo |

- **Aceite herdado:** os exemplos de `RF-001` "RLS em todas as tabelas de negócio" ganham as quatro tabelas.
- **e2e (`tests/e2e/regras.spec.ts`):** axe sem violações sérias na tela, nos diálogos e nas duas abas, em tema claro e escuro; menu por papel (Tech Lead, Tech Lead restrito, PO, Developer); só leitura para quem abre o endereço sem a permissão; filtros de severidade, categoria e status; contagem da aba de sugeridas; Tech Lead restrito não vê ações em regra de tenant; desvincular o repositório arquiva a regra dele.
- **API (Vitest + Postgres real, `apps/api/tests/rules.test.ts`, com a fila fake):**
  - criar: versão 1 ativa, evento com `rule_version_ids`, job enfileirado; validações com os textos da spec; `scopeId` de outro tenant ou sem acesso → 404; projeto arquivado aceito;
  - editar: versão 2; sem mudança → 200, sem versão, sem evento e sem job; trocar escopo → 400; regra não ativa → 409; duas edições simultâneas geram versões 2 e 3;
  - decisão: as três ações válidas, cada inválida → 409; aprovador gravado; eventos `rule.approved`, `rule.rejected`, `rule.archived`; aprovação enfileira o job;
  - leitura: filtros, paginação, visibilidade por papel e por projeto, `conflicts` só com regras legíveis, 404 de outro tenant;
  - efetivas: combinações de escopo; `status` conflitante → 400; repositório sem acesso → 404;
  - permissões: 403 para PO, Developer e Auditor antes da validação do corpo; Tech Lead restrito cria no próprio projeto e no repositório dele, 403 em regra de tenant, 404 em outro projeto;
  - achados: nova versão e arquivamento resolvem os achados abertos da regra;
  - `repositories.test.ts`: desvincular arquiva as regras ativas do repositório, recusa as sugeridas e grava os eventos.
- **Worker e `packages/rules` (Vitest + Postgres real, juiz fake):** `checkRuleConsistency` grava achado e consumo; não repete achado aberto; sai sem chamar o juiz para regra não ativa ou versão já conferida; conjunto de candidatas por escopo (regras de projetos diferentes não são comparadas); falha do juiz sem resposta não grava nada e deixa a versão pendente; resposta descartada grava o consumo e soma falha; no teto, a versão sai das pendências; o agendado reenfileira só as pendentes.
- **`packages/ai` (unitários, sem rede):** `redactSecrets` (chaves, tokens, PEM; texto comum intacto); o prompt põe o texto das regras só no bloco de dados; o adapter confere o `stop_reason` antes de ler o JSON, restringe a saída às chaves das candidatas enviadas, devolve o consumo por modelo (fallback) e leva o consumo no erro (transporte simulado, mensagem crua como a do SDK); `createAiClients` recusa o fake fora de teste.
- **Banco (`packages/db/tests/rules.test.ts`, `rules-repo.test.ts`):** isolamento RLS das quatro tabelas; `CHECK` do escopo; únicos (versão por regra, achado aberto); FKs compostas (usuário e regra de outro tenant recusados); `UPDATE` e `DELETE` recusados em `rule_versions` e `ai_usage_records`; incremento de versão sob concorrência; `listEffectiveRules`; migração e down num banco limpo.
- **Contrato:** `rules-parity.test.ts`; casos de entrada (`scopeId` por escopo, aparar, mensagens); `pnpm contract:check` verde; `catalog-parity.test.ts` com os catálogos de regra.
- **Unitários de domínio:** `decideRule` (todas as combinações de status e ação), `canEditRule`, `ruleContentChanged`, `ruleAppliesToRepository`, `rulesCanApplyTogether`, `canManageRuleScope`, `canReadRuleScope`.
- **Web:** `menu.test.ts` com o item novo e a visibilidade em qualquer escopo.
- **Script:** teste do `seed-rules` contra o banco de teste (grava as três, segunda execução não duplica, tenant inexistente falha com mensagem clara).

## Riscos e decisões

- **Dependências novas:**
  - `@anthropic-ai/sdk` em `packages/ai`: cliente oficial da Claude API, previsto no ADR-0007.
  - `bullmq` em `apps/api` (já usado no worker): a API passa a enfileirar. O `ioredis` já está lá.
- **ADR:** proponho não abrir um novo. IA no worker e achados de consistência estão no ADR-0007, e a fila é a stack da constituição. Se você preferir registrar "a API enfileira jobs e as filas têm prefixo por ambiente" como ADR-0009, entra na Fase A.
- **Fila compartilhada com o compose:** o e2e na 3101 e o worker do compose usam o mesmo Redis. Sem prefixo próprio, o worker do compose (modo real) pegaria os jobs do teste. Por isso `QUEUE_PREFIX`: o Playwright usa um prefixo só dele na API e no worker que ele sobe.
- **Worker no e2e:** é um processo sem porta HTTP. Subo pelo `webServer` do Playwright se a versão instalada aceitar esperar por saída do processo; senão, por `globalSetup`. Confirmo na primeira tarefa que mexe no `playwright.config.ts`.
- **Job perdido:** se o Redis falhar no enfileiramento, a regra é salva e a checagem não roda na hora. O agendado diário cobre, por `consistency_checked_version`. É o mesmo desenho da sincronização do webhook do Jira.
- **Claude API fora ou sem chave:** o job falha, tenta de novo (3 tentativas, espera de 1 e 2 minutos) e a versão fica pendente até o agendado. Salvar regra nunca depende da IA.
- **Recusa do modelo:** o pedido vai com fallback no servidor (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`). Se a cadeia toda recusar, conta como resposta descartada (ver o teto acima).
- **Modelo e esforço:** padrão `claude-sonnet-5-5` (o do `.env.example`), com `output_config.effort: "high"` explícito; baixar o esforço exige medir a qualidade dos vereditos antes.
- **Custo:** uma chamada por lote de candidatas a cada versão nova ou aprovação. Lotes de até 50 regras. O teto de US$ 150/mês do ADR-0007 não é ameaçado por esse volume, mas não há limite por tenant nesta feature.
- **Aviso com atraso:** o cenário "Regras em conflito" diz "quando a segunda é salva"; como o job é assíncrono, o aviso aparece segundos depois, ao recarregar. O teste de aceite recarrega até ver.
- **Falso positivo da IA:** o achado é só aviso e some quando uma das regras muda ou é arquivada. Não há ação "dispensar aviso" (a spec não pede).
- **Conteúdo das regras:** vai ao modelo delimitado como dado, depois de `redactSecrets`. Eventos levam ids, escopo, categoria, severidade e os nomes dos campos alterados, nunca o texto. Nada do texto é logado.
- **`scope_id` sem FK:** a integridade fica no service e no `CHECK`. O RLS impede apontar para projeto de outro tenant na escrita (a busca devolve 404).
- **Pontos em que a spec deixa margem (valem com a aprovação deste plano; os textos são confirmados na aprovação do mockup):**
  - campos novos de `Rule` e `RuleVersion` (itens 1 a 3 do OpenAPI) e os três eventos novos;
  - `consistency_checked_version` e o agendado diário;
  - segredo encontrado no texto da regra é trocado por um marcador antes da chamada; a regra é salva como digitada;
  - o aviso cita a versão da outra regra gravada no achado; achado aberto some na hora em que uma das regras muda, e volta se o job confirmar o conflito;
  - não há evento de domínio para achado criado pelo job (o registro é o próprio `consistency_findings`);
  - as três regras de exemplo: "Nunca registrar dados pessoais em logs" (compliance, bloqueante), "Toda rota pública exige autenticação" (segurança, bloqueante), "Migrações precisam ser reversíveis" (arquitetura, aviso), todas no escopo do tenant. As duas primeiras severidades vêm das specs; a terceira e as descrições são proposta minha;
  - o seed não enfileira a checagem; o agendado diário confere essas regras;
  - títulos repetidos não são recusados (a spec não tem texto para isso);
  - regra recusada ou arquivada não volta (o glossário não tem essas transições);
  - textos fora da spec entram no mockup com selo "proposto": rótulos dos status (Ativa, Sugerida, Recusada, Arquivada) e dos escopos, campos do formulário, "Regra atualizada.", avisos de aprovar, recusar e arquivar, confirmação do arquivamento, "O escopo de uma regra não pode ser alterado.", "Repositório desvinculado", estados vazios e o título do histórico.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (domínio sem fornecedor; ORM só em `packages/db`; SDK de IA só em `packages/ai`; o módulo `rules` e os pacotes `ai` e `rules` já estão na lista)
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; `AI_PROVIDER` e `QUEUE_PREFIX` entram no `.env.example`
