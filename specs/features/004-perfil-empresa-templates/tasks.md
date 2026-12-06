# Tarefas — Feature 004

> Gerado a partir de `plan.md` (aprovado em 2026-12-06). Cada tarefa: pequena (≤ ~1 hora de trabalho do agente), verificável, com o teste vindo antes.
> `[P]` marca tarefas que podem rodar em paralelo. `[manual]` precisa do Luigi e de fornecedor real (fora do CI). `[aprovação]` para até o Luigi aprovar.
> Pré-requisito: features 001 a 003 na main; `docker compose up -d postgres redis` para os testes; com o compose inteiro no ar, e2e com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`.

**Preparação do Luigi (só antes da T29):** o site Jira gratuito da 002 conectado a um tenant local, com um projeto e permissão para criar tarefa.

## Fase A — Contratos e testes

- [x] T01 Contrato OpenAPI, itens 1 a 12 do plano:
  - limites em `CompanyProfile`, `IssueTemplateField` e `IssueTemplateInput`;
  - descrições de `GET|PUT /company-profile` e `GET|PUT /projects/{projectId}/profile` (perfil vazio sem linha, substituição total, permissão, projeto arquivado aceito);
  - `GET /issue-templates`: lista do tenant sem `projectId`, efetiva com `projectId`, resposta 404;
  - `POST /issue-templates`: resposta 404, texto do 409, textos de validação, permissão por escopo;
  - `PUT` e `DELETE /issue-templates/{templateId}`: tipo e escopo fixos, regra da versão, exclusão física.

  — **verificação:** `pnpm contract:check` passa
- [x] T02 [P] Modelo de dados, itens 1 a 7 do plano:
  - policy das convenções com `nullif(...)`;
  - `CompanyProfile` e `ProjectProfile` nascendo no primeiro `PUT`, com quem lê e quem escreve;
  - regras, FKs e exclusão de `IssueTemplate`;
  - nota do enum `issue_type`;
  - cinco `event_type` novos;
  - seed sem `company_profiles`.

  — **verificação:** revisão do diff contra o plano; nenhuma menção a "`company_profiles` vazio" sobra no seed
- [x] T03 [P] Constituição: incluir `company-profile` e `issue-templates` na lista de módulos da API (§2). — **verificação:** diff de `specs/constitution.md` com só essa mudança
- [x] T04 `packages/contracts/src/profiles.ts`: `companyProfileSchema`, `companyProfileInputSchema`, `projectProfileSchema`, `projectProfileInputSchema`, `PROFILE_MESSAGES`; exportação em `index.ts`. Teste primeiro, em `packages/contracts/tests/profiles-parity.test.ts`:
  - paridade Zod × OpenAPI dos quatro endpoints e dos dois schemas;
  - limites (201 termos, critério com 301 caracteres, descrição com 5001);
  - texto vazio ou só com espaços vira nulo; chave ausente vira nulo ou lista vazia.

  — **verificação:** `profiles-parity.test.ts` falha por schema inexistente e passa depois
- [x] T05 [P] `packages/contracts/src/issue-templates.ts`: `ISSUE_TYPES`, `issueTypeSchema`, `issueTemplateFieldSchema`, `issueTemplateInputSchema`, `issueTemplateSchema`, `issueTemplateListSchema`, `listIssueTemplatesQuerySchema`, `ISSUE_TEMPLATE_MESSAGES`; exportação em `index.ts`. Teste primeiro, em `packages/contracts/tests/issue-templates-parity.test.ts`:
  - paridade dos quatro endpoints e dos três schemas;
  - sem campos → "Adicione ao menos um campo.";
  - chave repetida → "Cada campo precisa de uma chave única.";
  - rótulo repetido (inclusive com outra caixa e espaços nas pontas) → "Cada campo precisa de um rótulo único.";
  - chave fora do padrão, rótulo com quebra de linha, 51 campos e limites de tamanho recusados.

  — **verificação:** `issue-templates-parity.test.ts` falha por schema inexistente e passa depois
- [x] T06 Aceite, falhando:
  - `tests/acceptance/RF-007-perfis.feature` com os 3 cenários de perfil da spec e `steps/perfis.steps.ts`;
  - `tests/acceptance/RF-008-templates-de-tarefa.feature` com os 7 cenários de template e `steps/templates.steps.ts`;
  - `company_profiles`, `project_profiles` e `issue_templates` nos exemplos de "RLS em todas as tabelas de negócio" de `RF-001`.

  Os steps de tela supõem rótulos e papéis que os mockups (T18 a T20) confirmam. — **verificação:** `pnpm test:e2e` lista os 10 cenários novos e os 3 exemplos falhando pelo motivo esperado (rota 404, tabela inexistente, tela ausente); os demais continuam verdes
- [x] T07 Testes do banco, escritos antes da migração:
  - as três tabelas em `BUSINESS_TABLES` de `isolation.test.ts` (ler, alterar e inserir cruzado; zero linhas sem tenant);
  - `packages/db/tests/profiles-templates.test.ts`: único de `company_profiles` por tenant, de `project_profiles` por projeto e de `issue_templates` por escopo e tipo (o mesmo tipo no tenant e num projeto convivem); projeto e usuário de outro tenant recusados pelas FKs compostas.

  — **verificação:** `pnpm test --filter @issue-pilot/db` falha por tabela inexistente

## Fase B — Backend

- [x] T08 [P] Domínio, regras do template: `ISSUE_TYPES`, `ISSUE_TYPE_LABELS`, `normalizeFieldLabel`, `validateIssueTemplateFields`, `issueTemplateFieldsChanged`, `resolveEffectiveTemplates`. Teste primeiro, em `packages/domain/tests/issue-templates.test.ts`:
  - `no_fields`, `duplicate_key` e `duplicate_label`, cada um com o índice do campo;
  - mudança em obrigatório, ajuda, exemplo, ordem ou quantidade conta como alteração; campos iguais não contam;
  - efetivo por tipo: só tenant, só projeto, os dois (o do projeto vence), nenhum.

  — **verificação:** testes de `packages/domain` passam
- [x] T09 [P] Domínio, "Copiar modelo": `renderIssueTemplateModel(fields)`. Teste primeiro:
  - uma seção `## <rótulo>` por campo, na ordem, com linha em branco entre elas;
  - ajuda e exemplo como `<!-- ... -->`, só quando preenchidos, exemplo com o prefixo "Exemplo: ";
  - `-->` no texto vira `-- >`;
  - ajuda com várias linhas fica num só comentário.

  — **verificação:** testes de `packages/domain` passam
- [x] T10 [P] Domínio, eventos: construtores de `company_profile.updated`, `project_profile.updated` e `issue_template.created|updated|deleted`, com payload sem o texto digitado (tipo, escopo, versão, nomes dos campos alterados). Teste primeiro: forma do payload de cada um. — **verificação:** testes de `packages/domain` passam
- [x] T11 [P] Integrations: `missingMarkdownSections` ignora blocos `<!-- ... -->`. Teste primeiro, em `integration-providers.test.ts`:
  - seção só com comentário (numa linha e em várias) conta como faltando;
  - comentário seguido de conteúdo conta como preenchida;
  - conteúdo na mesma linha, depois do `-->`, conta como preenchida;
  - comentário sem fechar não esconde as seções seguintes;
  - os casos atuais continuam passando.

  — **verificação:** testes de `packages/integrations` passam
- [x] T12 Migração `0005_profiles_templates`:
  - schema Drizzle em `packages/db/src/schema/profiles.ts` e `issue-templates.ts`; `pnpm db:generate`;
  - parte manual depois de `--> statement-breakpoint`: RLS `ENABLE` + `FORCE`, policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid` e grants para `app_user` nas três tabelas;
  - `migrations/down/0005_profiles_templates.sql`.

  — **verificação:** os testes da T07 passam; `pnpm db:migrate:down` seguido de `pnpm db:migrate` roda limpo no banco local
- [x] T13 Repositórios do banco: `companyProfilesRepo`, `projectProfilesRepo` e `issueTemplatesRepo` (funções do plano), exportados em `packages/db/src/index.ts`. Teste primeiro, em `packages/db/tests/profiles-templates-repo.test.ts`:
  - `upsert` cria e depois substitui, sem segunda linha;
  - `listTemplates` sem projeto traz só o padrão do tenant; com projeto, o padrão e as sobreposições dele;
  - `updateTemplateFields` soma 1 à versão no próprio `UPDATE`;
  - `deleteTemplate` remove só a linha pedida.

  — **verificação:** `pnpm test --filter @issue-pilot/db` passa
- [x] T14 [P] API, perfil da empresa: módulo `company-profile` com controller e service; registro em `app.module.ts`. Teste primeiro, em `apps/api/tests/company-profile.test.ts`:
  - `GET` vazio sem linha; `PUT` cria e depois substitui;
  - limites → 400;
  - 403 `FORBIDDEN` para Tech Lead e Developer; leitura por qualquer papel;
  - evento `company_profile.updated` gravado;
  - um tenant não lê nem altera o perfil do outro.

  — **verificação:** `company-profile.test.ts` falha por rota 404 e passa depois
- [x] T15 [P] API, perfil do projeto: `ProjectProfileController` e `ProjectProfileService` no módulo `projects`. Teste primeiro, em `apps/api/tests/project-profile.test.ts`:
  - `GET` com todos os campos nulos sem linha; `PUT` cria e substitui;
  - 404 para projeto de outro tenant e para projeto sem acesso;
  - 403 para PO e Developer; Tech Lead restrito só salva o próprio projeto;
  - projeto arquivado aceito;
  - evento `project_profile.updated` com `projectId`.

  — **verificação:** `project-profile.test.ts` falha por rota 404 e passa depois
- [x] T16 API, templates, criação e leitura: módulo `issue-templates` com `GET` e `POST`; registro em `app.module.ts`. Teste primeiro, em `apps/api/tests/issue-templates.test.ts`:
  - criar no tenant e num projeto (versão 1, `createdBy`, evento);
  - sem campos, chave repetida e rótulo repetido → 400 com o texto da spec;
  - duplicado → 409 com o nome do tipo, inclusive com dois `POST` simultâneos;
  - lista sem `projectId` e com `projectId` (efetivo, com a origem em `projectId`); 404 para projeto sem acesso;
  - 403 para Developer antes da validação do corpo;
  - Tech Lead restrito cria no próprio projeto, recebe 403 no padrão do tenant e 404 em outro projeto.

  — **verificação:** os casos de criação e leitura falham por rota 404 e passam depois
- [x] T17 API, templates, edição e remoção: `PUT` e `DELETE /issue-templates/{templateId}`. Teste primeiro, no mesmo arquivo:
  - editar muda os campos → versão 2 e evento `issue_template.updated`;
  - salvar sem mudança → 200, mesma versão, sem evento;
  - trocar `issueType` ou `projectId` → 400;
  - remover → 204 e evento; remover o padrão do tenant mantém a sobreposição do projeto;
  - 404 para template de outro tenant; permissão pelo escopo do template gravado.

  — **verificação:** `issue-templates.test.ts` passa inteiro; os cenários "Tech Lead não edita perfil da empresa" e "Developer não edita templates" passam no aceite

## Fase C — Frontend

- [x] T18 [aprovação] Mockup `design/telas/perfil-da-empresa.html`, a partir da tabela de textos da spec e com o CSS base de `projetos.html`. Estados: perfil vazio; preenchido; adicionar e remover termo e critério; erro de validação; aviso de sucesso; visão só de leitura. Textos fora da spec com selo "proposto". — **verificação:** Luigi aprova o mockup e os textos; registro no Registro
- [x] T19 [P] [aprovação] Mockup `design/telas/templates-de-tarefa.html`. Estados:
  - lista por tipo no padrão do tenant, com versão, e tipo sem template;
  - seletor de escopo (padrão do tenant ou projeto), com a origem de cada template e a sobreposição;
  - editor de campos (chave, rótulo, obrigatório, ajuda, exemplo; adicionar, remover, reordenar);
  - os quatro erros (sem campos, chave repetida, rótulo repetido, duplicado);
  - "Copiar modelo" com o aviso;
  - remover com confirmação;
  - visão de papel restrito a um projeto.

  Textos fora da spec com selo "proposto". — **verificação:** Luigi aprova o mockup e os textos; registro no Registro
- [x] T20 [P] [aprovação] Mockup `design/telas/projetos.html`: seção **Perfil do projeto** em cada projeto (vazio, preenchido, edição, aviso de sucesso, só leitura, projeto arquivado sem a ação) e, dentro dela, os repositórios com a origem do perfil, "Personalizar perfil", o diálogo do perfil do repositório e "Usar o perfil do projeto" (adendo de 2026-12-06). Atualizar o status das três telas em `design/README.md`. — **verificação:** Luigi aprova a seção e os textos; registro no Registro
- [x] T21 [P] Menu: itens **Perfil da empresa** (`company_profile.manage`) e **Templates de tarefa** (`issue_templates.manage` em qualquer escopo), com os ícones novos no `app-shell`. Teste primeiro, em `apps/web/tests/menu.test.ts`:
  - PO e Tenant Admin veem os dois; Tech Lead vê só Templates;
  - Tech Lead restrito a um projeto vê Templates;
  - Developer e Auditor não veem nenhum.

  — **verificação:** `menu.test.ts` passa
- [x] T22 Tela Perfil da empresa (`/perfil-da-empresa`): página servidor com `GET /company-profile`, formulário conforme o mockup, server action do `PUT`, aviso "Perfil da empresa salvo.", erros da API por campo, só leitura sem `company_profile.manage`. — **verificação:** cenário "Salvar perfil da empresa" passa no aceite
- [x] T23 [P] Seção Perfil do projeto: componente `projetos/project-profile.tsx`, carregado ao abrir (server action com `GET /projects/{id}/profile`), salvar com o `PUT`, aviso "Perfil do projeto salvo.", edição só com `projects.manage` no projeto e escondida em projeto arquivado. — **verificação:** cenário "Salvar perfil do projeto" passa no aceite e os cenários de RF-004 continuam verdes
- [x] T24 Tela Templates de tarefa, parte 1 (`/templates-de-tarefa`): página servidor com `GET /issue-templates`; lista por tipo com versão; editor de campos; criar e editar; avisos e erros da spec vindos da validação e do 409. — **verificação:** cenários "Criar template de bug", "Editar template gera nova versão", "Template sem campos", "Chaves de campo repetidas" e "Template duplicado para o mesmo tipo e escopo" passam no aceite
- [x] T25 Tela Templates de tarefa, parte 2: seletor de escopo com os projetos ativos e a origem de cada template; criar e remover sobreposição; remover template com confirmação; "Copiar modelo" com `renderIssueTemplateModel` e a área de transferência; ações escondidas para quem não tem a permissão naquele escopo e em projeto arquivado. — **verificação:** cenário "Copiar modelo" passa no aceite
- [x] T26 e2e `tests/e2e/perfis-templates.spec.ts`:
  - axe sem violações sérias nas duas telas e na seção de perfil, nos temas claro e escuro;
  - só leitura para quem não pode editar;
  - sobrepor um template num projeto e voltar ao padrão ao removê-lo;
  - rótulo repetido mostra "Cada campo precisa de um rótulo único.";
  - projeto arquivado sem as ações de perfil e de template;
  - repositório com perfil próprio volta ao perfil do projeto (adendo de 2026-12-06).

  — **verificação:** `perfis-templates.spec.ts` passa

## Fase C2 — Perfil do repositório (adendo de 2026-12-06)

- [x] T33 Spec, contrato, modelo de dados e glossário com o perfil do repositório: cenário "Repositório com perfil próprio", dois textos novos, `GET|PUT|DELETE /repositories/{repositoryId}/profile`, `RepositoryProfile`, `RepositoryProfileInput` e a tabela `repository_profiles`. — **verificação:** `pnpm contract:check` passa
- [x] T34 `packages/contracts`: `repositoryProfileSchema`, `repositoryProfileInputSchema` e os textos novos em `PROFILE_MESSAGES`. Teste primeiro, em `profiles-parity.test.ts`: paridade dos três endpoints e dos dois schemas; corpo vazio vira tudo nulo; limites. — **verificação:** os casos novos falham por schema inexistente e passam depois
- [x] T35 [P] Domínio: `resolveRepositoryProfile` e `repositoryProfileChanges`. Teste primeiro: sem perfil próprio vem o do projeto com `source: project`; com perfil próprio vem ele por inteiro (campo nulo não herda); projeto sem perfil e repositório sem perfil dão tudo nulo. — **verificação:** testes de `packages/domain` passam
- [x] T36 Banco: migração `0006_repository_profiles` com down e `repositoryProfilesRepo`. Teste primeiro:
  - `repository_profiles` em `BUSINESS_TABLES` e nos exemplos de RF-001;
  - único por repositório; repositório de outro tenant recusado pela FK composta; apagar o repositório apaga o perfil;
  - `upsert` cria e substitui; `delete` devolve se havia linha.

  — **verificação:** `pnpm test --filter @issue-pilot/db` falha por tabela inexistente e passa depois; down e up limpos no banco local
- [x] T37 API: `RepositoryProfileController` e `RepositoryProfileService` no módulo `projects`. Teste primeiro, em `apps/api/tests/repository-profile.test.ts`:
  - `GET` sem perfil próprio devolve o do projeto com `source: project`; com perfil próprio, o do repositório por inteiro;
  - `PUT` cria e substitui, com evento `repository_profile.updated`; `DELETE` volta ao projeto, é idempotente e grava `repository_profile.removed` só quando havia perfil;
  - 404 para repositório de outro tenant e de projeto sem acesso; 403 para PO e Developer; Tech Lead restrito só no próprio projeto;
  - projeto arquivado aceito; desvincular o repositório apaga o perfil.

  — **verificação:** `repository-profile.test.ts` falha por rota 404 e passa depois
- [x] T38 Aceite, falhando: cenário "Repositório com perfil próprio" em `RF-007-perfis.feature` com os steps. — **verificação:** o cenário falha por tela ausente
- [x] T39 Tela: repositórios dentro da seção Perfil do projeto, com a origem do perfil, "Personalizar perfil", edição em diálogo e "Usar o perfil do projeto", conforme o mockup aprovado na T20. — **verificação:** cenário "Repositório com perfil próprio" passa no aceite

## Fase D — Fechamento

- [x] T27 Todos os testes de aceite passando (RF-007, RF-008 e os exemplos novos de RF-001), com `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`. — **verificação:** saída do Playwright no Registro
- [x] T28 `pnpm lint && pnpm typecheck`, `pnpm test` e `pnpm build` verdes. — **verificação:** saídas resumidas no Registro
- [x] T29 [manual] Roteiro com o Jira real:
  - copiar o modelo de um template com ajuda e exemplo e colar na descrição de uma tarefa no site Jira gratuito, sem editar;
  - ler a tarefa por `IssueTrackerProvider.getIssue` (tenant certo, não os de teste) e conferir o texto que o editor gravou para os comentários;
  - passar a descrição por `validateTemplate`: todas as seções obrigatórias precisam vir como faltando;
  - preencher uma seção e conferir que só ela deixa de faltar.

  Se o editor alterar o marcador do comentário, parar e trazer o texto gravado ao Luigi antes de mudar a leitura. — **verificação:** resultados no Registro
- [x] T30 Atualizar `spec.md` se algo mudou na execução; status → concluída; `specs/features/README.md` e `design/README.md` com o status. — **verificação:** diff revisado
- [x] T31 Adicionar ao `AGENTS.md` as armadilhas novas (no mínimo: perfis sem linha até o primeiro `PUT`; permissão de template conferida no service pelo escopo; comentários `<!-- ... -->` ignorados na leitura das seções). — **verificação:** diff revisado
- [x] T32 Rodar a skill `verificacao` e registrar o resultado. — **verificação:** resultado no Registro

## Registro

<!-- O agente anota aqui decisões tomadas durante a execução e dúvidas que surgirem. -->

- 2026-12-05 — Spec aprovada pelo Luigi (data informada por ele; o pedido de início da feature chegou em 2026-12-06).
- 2026-12-06 — Antes do plano, cinco perguntas foram decididas por ele, seguindo as recomendações (spec › Decisões registradas):
  - os três mockups são criados na fase de frontend e aprovados antes das telas;
  - ajuda e exemplo do "Copiar modelo" saem como `<!-- ... -->`, e a leitura das seções passa a ignorar esses blocos;
  - rótulo único no template, com o texto "Cada campo precisa de um rótulo único.";
  - projeto arquivado: a API aceita perfil e template, a tela esconde as ações;
  - `company_profiles` e `project_profiles` sem seed: perfil vazio no `GET` e linha criada no primeiro `PUT`.
- 2026-12-06 — Plano aprovado pelo Luigi, com estas decisões:
  - módulos `company-profile` e `issue-templates` na API, incluídos na lista da constituição sem ADR; o perfil do projeto fica no módulo `projects`;
  - `GET /issue-templates` devolve o padrão do tenant sem `projectId` e o template efetivo por tipo com `projectId`;
  - papel restrito a projeto só mexe nos templates daquele projeto;
  - tipo e escopo do template não mudam na edição; a versão só sobe quando os campos mudam;
  - limites de tamanho e de quantidade como no plano; termos repetidos no glossário não são recusados;
  - Perfil da empresa no menu só para quem edita; seção Perfil do projeto para todos que enxergam o projeto;
  - nenhuma dependência nova; teste manual do comentário colado no Jira real (T29).
- 2026-12-06 — T01: OpenAPI com os 12 itens do plano; `pnpm contract:check` passa. Três ajustes além da lista:
  - `IssueTemplate` deixou de ser `allOf` e virou objeto com as propriedades explícitas (mesmo conteúdo), porque o teste de paridade não lê `allOf`;
  - os critérios de DoR e DoD viraram o schema `DefinitionCriterion` (um só lugar para os limites);
  - `GET /issue-templates` ganhou a resposta 400 (`projectId` que não é uuid).
- 2026-12-06 — T02/T03: modelo de dados atualizado (policy das convenções com `nullif`, perfis sem seed e criados no primeiro `PUT`, regras e FKs de `issue_templates`, nota do enum, cinco `event_type`); `company-profile` e `issue-templates` na lista de módulos da constituição.
- 2026-12-06 — T04/T05: `packages/contracts/src/profiles.ts` e `issue-templates.ts`. Os dois testes de paridade falharam antes (32 de 32, schemas inexistentes) e passam depois. `packages/contracts`: 110 testes.
- 2026-12-06 — T06: `RF-007-perfis.feature` (3 cenários), `RF-008-templates-de-tarefa.feature` (7 cenários), steps e os 3 exemplos novos de RF-001.
  - O step "clico em {string}" já existia para Integrações; ele agora encaminha "Copiar modelo" para a tela de templates.
  - Os cenários de template sem papel declarado rodam como PO.
  - Falhas antes (`E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e`): 27 failed, 74 passed, 2 skipped. Os 10 cenários novos falham por rota 404 ou tela ausente; os 17 de RF-001 falham no Contexto por `relation "company_profiles" does not exist`. Nenhum outro cenário quebrou.
- 2026-12-06 — T07: as três tabelas entraram em `BUSINESS_TABLES` de `isolation.test.ts`, e `profiles-templates.test.ts` cobre únicos, FKs compostas, enum e leitura cruzada. Falha antes: 13 testes com `relation ... does not exist` e o `isolation.test.ts` inteiro no `beforeAll`.
- 2026-12-06 — T08/T09/T10: domínio em `issue-templates/template.ts`, `issue-templates/model.ts` e `profiles/profile.ts`. Falha antes: 25 de 25 (funções inexistentes); depois, `packages/domain` com 106 testes. Dois desvios do plano:
  - os eventos seguem o padrão do pacote (tipos `ProfileEventType` e `IssueTemplateEventType`, sem construtores); o que é testado é o payload (`companyProfileChanges`, `projectProfileChanges`, `issueTemplateEventPayload`);
  - o payload dos eventos de template leva tipo, escopo, versão e contagem de campos, sem chaves nem rótulos.
- 2026-12-06 — T11: `missingMarkdownSections` tira os comentários antes de ler as seções. Falha antes: 4 dos 5 testes novos (o de conteúdo na mesma linha já passava); depois, `packages/integrations` com 128 testes. Um `<!--` sem fechar vale só até o fim da linha.
- 2026-12-06 — T12: migração `0005_profiles_templates` com o enum `issue_type`, as três tabelas, RLS e down. Os grants vêm dos privilégios padrão do `migrator` (bootstrap), como nas migrações anteriores. `pnpm db:migrate`, `pnpm db:migrate:down` e `pnpm db:migrate` de novo rodaram limpos no banco local; os testes da T07 passam.
- 2026-12-06 — T13: `companyProfilesRepo`, `projectProfilesRepo` e `issueTemplatesRepo`. O teste foi escrito junto com os repositórios; conferi a falha tirando os três arquivos (`Cannot find module './repositories/company-profiles.js'`) e repondo. `packages/db`: 139 testes.
- 2026-12-06 — T14/T15/T16/T17: módulos `company-profile` e `issue-templates`, e o perfil do projeto no módulo `projects`. Os três arquivos de teste falharam antes (46 de 49, rotas 404; os 3 que já passavam são o 404 de id inválido e os dois testes de função pura) e passam depois. Suíte da API: 276 testes. No aceite, "Tech Lead não edita perfil da empresa" e "Developer não edita templates" passam.
  - `RequirePermission` ganhou a opção `anyScope`: o guard barra quem não tem `issue_templates.manage` em nenhum escopo (403 antes da validação do corpo) e o service confere o escopo exato (403 no padrão do tenant, 404 em projeto que o usuário não enxerga).
  - Texto fora da spec: "O tipo e o escopo de um template não podem ser alterados." (400 no `PUT`), em `ISSUE_TEMPLATE_MESSAGES.immutableScope`; entra no mockup com selo "proposto".
  - O teste "Copiar modelo × leitura das seções" ficou em `apps/api/tests/issue-templates.test.ts`, o único lugar que enxerga o domínio e o `packages/integrations` juntos.
  - `catalog-parity.test.ts` confere que os tipos de tarefa do domínio e do contrato são os mesmos.
- 2026-12-06 — T18/T19/T20: mockups escritos e aguardando a aprovação do Luigi (tarefas ainda abertas): `design/telas/perfil-da-empresa.html`, `design/telas/templates-de-tarefa.html` e a seção "Perfil do projeto" em `design/telas/projetos.html` (textos novos com selo "proposto (004)"). Cada estado foi aberto no Chromium nos temas claro e escuro, sem erro de script. `design/README.md` marca as três telas como "aguardando aprovação".
  - Decisões de tela embutidas nos mockups, para confirmar: "Novo template" com seletor de tipo que não bloqueia tipo já existente (é assim que o 409 "Já existe um template..." aparece); no escopo de projeto, "Personalizar neste projeto" e "Usar o padrão da empresa"; perfil do projeto como seção recolhível dentro do projeto, com edição em diálogo; linhas em branco do glossário e dos critérios ignoradas ao salvar.
- 2026-12-06 — T21: itens **Perfil da empresa** e **Templates de tarefa** no menu. Falha antes: 3 testes de `menu.test.ts` (os dois novos e o da lista por papel); depois, 8 de 8. O menu ganhou `anyScope`, usado só por Templates de tarefa.
- 2026-12-06 — Adendo decidido pelo Luigi durante a execução: perfil por repositório, como sobreposição do perfil do projeto (spec › Decisões registradas; plano › Adendo). Motivo: um projeto pode ter repositórios com stacks diferentes (backend em Go e front em Next no mesmo projeto). O que já estava pronto do perfil do projeto continua valendo. Tarefas novas na Fase C2 (T33 a T39); a T20 e a T26 foram estendidas.
- 2026-12-06 — T33: spec (cenário novo e dois textos), OpenAPI (`GET|PUT|DELETE /repositories/{repositoryId}/profile`, `RepositoryProfile`, `RepositoryProfileInput`), modelo de dados (`repository_profiles`, dois `event_type`) e glossário ("Perfil do repositório"). `pnpm contract:check` passa.
- 2026-12-06 — T34: `repositoryProfileSchema`, `repositoryProfileInputSchema` e os textos "Perfil do repositório salvo." e "O repositório voltou a usar o perfil do projeto.". Falha antes: 8 casos novos de `profiles-parity.test.ts`; depois, `packages/contracts` com 118 testes.
- 2026-12-06 — T35: `resolveRepositoryProfile` e `repositoryProfileChanges` no domínio. Falha antes: 4 testes (funções inexistentes); depois, 110 testes.
- 2026-12-06 — T36: migração `0006_repository_profiles` (tabela, único por repositório, FK composta com `ON DELETE CASCADE`, RLS no padrão `nullif`) com down, e `repositoryProfilesRepo`. Falha antes: 6 testes com `relation "repository_profiles" does not exist`; depois, `packages/db` com 148 testes. `db:migrate`, `db:migrate:down` e `db:migrate` rodaram limpos no banco local. Usei uma migração nova em vez de mexer na `0005`, que já estava aplicada.
- 2026-12-06 — T37: `RepositoryProfileController` e `RepositoryProfileService` no módulo `projects`. Conferi a falha tirando o controller do módulo: 11 de 12 com rota 404; com as rotas, 12 de 12. Suíte da API: 288 testes. Um perfil próprio salvo vazio continua sendo próprio (não volta ao do projeto); só o `DELETE` devolve o repositório ao perfil do projeto.
- 2026-12-06 — T38: cenário "Repositório com perfil próprio" em `RF-007-perfis.feature`, com os steps. Falha antes: tela ausente (botão "Perfil do projeto" não existe). No mesmo e2e, os 12 exemplos de "RLS em todas as tabelas de negócio" passam, já com as quatro tabelas da 004.
- 2026-12-06 — T20 (estendida): o mockup de Projetos mostra, dentro da seção Perfil do projeto, a lista de repositórios com a origem do perfil, "Personalizar perfil", o diálogo "Perfil do repositório" e "Usar o perfil do projeto". Aberto no Chromium nos dois temas, sem erro de script. Continua aguardando a aprovação do Luigi.
- 2026-12-06 — T18/T19/T20: mockups aprovados pelo Luigi, com os textos "proposto" e as decisões de tela (spec › Decisões registradas). `design/README.md` marca as três telas como aprovadas e implementadas.
- 2026-12-06 — T22: tela Perfil da empresa (`/perfil-da-empresa`), com a visão só de leitura para quem não tem `company_profile.manage`. O cenário "Salvar perfil da empresa", que falhava por tela ausente, passa.
- 2026-12-06 — T23/T39: seção Perfil do projeto em `projetos/project-profile.tsx`, com o perfil dos repositórios dentro dela; os perfis são carregados ao abrir a seção. "Salvar perfil do projeto" e "Repositório com perfil próprio" passam; os 11 cenários de RF-004 continuam verdes.
- 2026-12-06 — T24/T25: tela Templates de tarefa (`/templates-de-tarefa`), com o escopo em `?projeto=<id>` como no Mapeamento de status. Os 7 cenários de RF-008 passam.
  - "Copiar modelo" falhou na primeira execução por causa do teste, não da tela: no Windows a área de transferência devolve CRLF. O step passou a separar as linhas com `/\r?\n/`.
  - `suggestFieldKey` (chave sugerida a partir do rótulo) tem teste em `apps/web/tests/field-key.test.ts`; esse teste foi escrito junto com a função.
  - Peças de formulário compartilhadas pelas telas novas ficaram em `apps/web/components/ui/form.tsx`; a tela de Projetos da 003 continua com as suas.
- 2026-12-06 — T26: `tests/e2e/perfis-templates.spec.ts`, 7 testes. Na primeira execução o de acessibilidade falhou com `label-content-name-mismatch` (botões "Subir", "Descer", "Remover campo" e "Personalizar perfil" com `aria-label` sem o texto visível). Corrigi os rótulos na tela, nos steps e nos mockups; depois, 7 de 7.
- 2026-12-06 — T27: `E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e` → **110 passed, 2 skipped**, 0 failed. Os pendentes são os mesmos da 003 ("Desativar usuário revoga tokens de CLI", `@depende-007`, e "Admin informa a conta do Jira", `@depende-010`). RF-007: 4 de 4; RF-008: 7 de 7; "RLS em todas as tabelas de negócio": 12 exemplos, com as quatro tabelas da 004.
- 2026-12-06 — T28: `pnpm lint` (eslint e prettier) limpo; `pnpm typecheck` 15 de 15 tarefas; `pnpm test` com integrations 128, domain 110, contracts 118, config 7, db 148, web 13, worker 9 e api 288, todos passando; `pnpm build` 11 de 11 tarefas.
- 2026-12-06 — T31: nove armadilhas novas no `AGENTS.md` (perfis sem seed, sobreposição por inteiro do perfil do repositório, `anyScope`, regras do template, comentários do "Copiar modelo", catálogo de tipos duplicado, `allOf` no teste de paridade, `aria-label` com o texto visível, área de transferência no e2e).
- 2026-12-06 — T32, skill `verificacao`:
  - **Comandos:** lint, typecheck, testes, build, `pnpm contract:check` e o e2e completo passam no estado final (números acima).
  - **Spec:** os 11 cenários do bloco Gherkin são idênticos aos dos dois `.feature` (conferido por diff) e passam. Os 16 textos da tabela existem no código. Fora da tabela, só o que os mockups aprovados trouxeram.
  - **Contrato:** rotas, corpos e códigos cobertos pelos testes de paridade Zod × OpenAPI e pelos testes da API; as duas migrações (`0005`, `0006`) correspondem ao `modelo-de-dados.md` e têm down.
  - **Interface:** as três telas abertas no Chromium com dados reais e comparadas com os mockups, em 1280 px e em largura de celular. Sem diferença de texto. Em largura de celular o menu, agora com sete itens, quebra em duas linhas.
  - **Higiene:** nenhuma variável de ambiente nova, nenhum `console.log` e nenhum segredo; os eventos não levam o texto digitado.
  - **Em aberto:** T29 (teste manual do comentário colado no Jira real) e, por causa dela, a T30: o conteúdo da spec, o `design/README.md` e o `AGENTS.md` já estão atualizados, mas o status da spec continua "aprovada" e o `specs/features/README.md` não foi tocado até a T29 passar.
- 2026-12-06 — T29 (manual, com o Luigi): Jira real `issuepilotdev.atlassian.net`, tenant `minha-empresa`. O Luigi criou o template de Bug ("Passos para reproduzir" e "Criterios de aceite" obrigatórios, "Ambiente" opcional), copiou o modelo e colou em duas tarefas. Li as duas por `IssueTrackerProvider.getIssue`, com a credencial do tenant, e passei por `validateTemplate` com os obrigatórios do template gravado:
  - KAN-4, modelo colado sem editar: faltam "Passos para reproduzir" e "Criterios de aceite". O editor do Jira gravou os comentários como texto, sem alterar o marcador (`<!-- Descreva o caminho até o erro -->`), e a leitura os ignorou.
  - KAN-1, seções preenchidas: nada faltando.
  - Os títulos chegam como `## <rótulo>` em linhas próprias. Nenhuma mudança na leitura foi necessária.
  - Observação para a 010: a comparação do título ignora maiúsculas, mas não acentos ("Criterios" e "Critérios" são seções diferentes). Não é problema para quem cola o modelo; pode ser para quem digita o título à mão.
  - Observação fora da 004: a integração Jira desse tenant está com `webhook_jql` nulo, embora o projeto tenha a chave `PAG`; conferir quando a 009 usar o webhook.
  - O script de leitura era temporário (`scripts/zz-t29.ts`) e foi apagado.
- 2026-12-06 — T30: spec com status "concluída" e `specs/features/README.md` com a 004 entre as concluídas. As mudanças de conteúdo da spec (adendo do perfil por repositório, decisões de tela) e o `design/README.md` já estavam registrados.
