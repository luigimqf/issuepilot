# Plano técnico — Feature 004

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-05, com as decisões de 2026-12-06). Plano aprovado por Luigi em 2026-12-06.

## Resumo da abordagem

A feature cria três tabelas (`company_profiles`, `project_profiles`, `issue_templates`) e os oito endpoints que o contrato já lista para elas. Os dois perfis são documentos únicos por dono (tenant ou projeto): o `GET` devolve o perfil vazio enquanto a linha não existe e o `PUT` substitui tudo, criando a linha na primeira vez. Os templates são um por tipo e escopo (padrão do tenant ou sobreposição de um projeto), com `version` que sobe a cada edição que muda os campos. As regras do template (ao menos um campo, chave única, rótulo único) e o texto do "Copiar modelo" são funções puras do domínio, usadas pela API e pela tela. A leitura das seções da descrição (`missingMarkdownSections`, da 002) passa a ignorar comentários `<!-- ... -->`, para que o modelo colado sem preencher não conte como tarefa completa. No console entram as telas **Perfil da empresa** e **Templates de tarefa** e a seção **Perfil do projeto** dentro de Projetos. Não há worker, fila, fornecedor externo nem IA nesta feature.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `CompanyProfile` (schema): limites que hoje não existem.
   - `domainGlossary`: até 200 itens; `term` de 1 a 120 caracteres; `definition` de 1 a 1000.
   - `definitionOfReady` e `definitionOfDone`: até 50 itens cada; `criterion` de 1 a 300 caracteres.
   - `companyDescription` e `prStandard` continuam com 5000.
2. `GET /company-profile`: a descrição diz que qualquer usuário do tenant lê e que, sem perfil salvo, a resposta é o perfil vazio (textos nulos, listas vazias).
3. `PUT /company-profile`: a descrição diz que o corpo substitui o perfil inteiro (chave ausente = nulo ou lista vazia), que a linha é criada no primeiro salvamento e que a permissão é `company_profile.manage` no tenant inteiro.
4. `ProjectProfile` (schema): sem mudança de campos nem de limites.
5. `GET /projects/{projectId}/profile`: a descrição diz que quem enxerga o projeto lê (sem acesso → 404) e que, sem perfil salvo, todos os campos vêm nulos.
6. `PUT /projects/{projectId}/profile`: a descrição diz que o corpo substitui o perfil inteiro, que a permissão é `projects.manage` no tenant inteiro ou no projeto e que projeto arquivado é aceito.
7. `GET /issue-templates`: descrever o que a lista traz.
   - Sem `projectId`: os templates padrão do tenant (`projectId` nulo).
   - Com `projectId`: o template efetivo de cada tipo para o projeto: a sobreposição do projeto ou, sem ela, o padrão do tenant. O `projectId` de cada item diz de onde ele vem (nulo = herdado do tenant).
   - Tipo sem template em nenhum dos dois escopos não aparece.
   - Acrescentar a resposta `404` (projeto inexistente ou sem acesso).
8. `POST /issue-templates`:
   - acrescentar a resposta `404` (projeto do corpo inexistente ou sem acesso);
   - a descrição traz o texto do 409 ("Já existe um template para {tipo} neste escopo. Edite o existente.") e os textos de validação (sem campos, chave repetida, rótulo repetido);
   - a permissão é `issue_templates.manage` no escopo do template: tenant inteiro para o padrão do tenant; tenant inteiro ou o próprio projeto para a sobreposição.
9. `PUT /issue-templates/{templateId}`: a descrição diz que `issueType` e `projectId` não mudam na edição (valor diferente do gravado → 400), que a versão só sobe quando os campos mudam e que a permissão segue o escopo do template gravado.
10. `DELETE /issue-templates/{templateId}`: a descrição diz que a exclusão é física, que remover o padrão do tenant não remove as sobreposições e que a permissão segue o escopo do template.
11. `IssueTemplateField` (schema): `key` com até 60 caracteres; `label` de 1 a 120, em uma linha só; `help` até 500; `example` até 2000.
12. `IssueTemplateInput` (schema): `fields` com no máximo 50 itens.

### `contracts/modelo-de-dados.md`

1. Convenções: o trecho de SQL da policy passa a mostrar `nullif(current_setting('app.tenant_id', true), '')::uuid`, que é o padrão real desde a 001 (armadilha do AGENTS.md).
2. `CompanyProfile`: a linha nasce no primeiro `PUT`; quem lê (qualquer usuário do tenant) e quem escreve (`company_profile.manage`); limites do item 1 acima.
3. `ProjectProfile`: a linha nasce no primeiro `PUT`; FK `(tenant_id, project_id)` → `projects`; quem lê (quem enxerga o projeto) e quem escreve (`projects.manage` no tenant ou no projeto).
4. `IssueTemplate`:
   - regras: chave e rótulo únicos dentro do template (rótulo sem diferenciar maiúsculas);
   - `version` começa em 1 e sobe quando os campos mudam;
   - `issue_type` e `project_id` não mudam depois de criado;
   - FK `(tenant_id, project_id)` → `projects` e `(tenant_id, created_by)` → `users`;
   - exclusão física (gera `issue_template.deleted`);
   - quem lê e quem escreve, como no item 8 do OpenAPI.
5. Enums: `issue_type` já está na tabela, mas ainda não existe no banco; nasce na migração desta feature.
6. `DomainEvent` (exemplos de `event_type`): `company_profile.updated`, `project_profile.updated`, `issue_template.created`, `issue_template.updated`, `issue_template.deleted`.
7. Dados iniciais: sai o "`company_profiles` vazio" da criação do tenant (decisão de 2026-12-06).

### `packages/contracts` (Zod espelhando o OpenAPI)

- `src/profiles.ts`, novo: `companyProfileSchema`, `companyProfileInputSchema`, `projectProfileSchema`, `projectProfileInputSchema` e `PROFILE_MESSAGES` ("Perfil da empresa salvo.", "Perfil do projeto salvo."). Os de entrada aparam espaços e transformam texto vazio em nulo.
- `src/issue-templates.ts`, novo: `ISSUE_TYPES`, `issueTypeSchema`, `issueTemplateFieldSchema`, `issueTemplateInputSchema`, `issueTemplateSchema`, `issueTemplateListSchema`, `listIssueTemplatesQuerySchema` e `ISSUE_TEMPLATE_MESSAGES` (os textos da spec, com `duplicate(tipo)`).
- `src/index.ts`: exporta os dois arquivos.
- A validação de chave e rótulo repetidos entra no schema de entrada com as mensagens da spec, como a 002 fez no mapeamento de status; o domínio repete a regra antes de gravar.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato | Itens acima | `contracts/openapi.yaml`, `contracts/modelo-de-dados.md`, `packages/contracts/src/profiles.ts`, `packages/contracts/src/issue-templates.ts`, `packages/contracts/src/index.ts` |
| Domínio | `validateIssueTemplateFields(fields)` → problemas `no_fields`, `duplicate_key`, `duplicate_label`, com o índice do campo; `normalizeFieldLabel` (apara e põe em minúsculas); `issueTemplateFieldsChanged(a, b)`; `resolveEffectiveTemplates(tenant, project)` (um por tipo, o do projeto vence); `renderIssueTemplateModel(fields)` → texto do "Copiar modelo"; `ISSUE_TYPES` e `ISSUE_TYPE_LABELS` (Feature, Bug, Chore, Spike); construtores dos cinco eventos | `packages/domain/src/issue-templates/template.ts`, `packages/domain/src/issue-templates/model.ts`, `packages/domain/src/profiles/events.ts`, `packages/domain/src/index.ts` |
| Banco | Migração `0005_profiles_templates`: enum `issue_type`; tabelas `company_profiles` (único `tenant_id`), `project_profiles` (único `(tenant_id, project_id)`) e `issue_templates` (índice único `(tenant_id, coalesce(project_id, uuid_nil), issue_type)`, o mesmo padrão de `status_mappings`); FKs compostas com `tenant_id` para `projects` e `users`; RLS `ENABLE` + `FORCE` e policy `tenant_isolation` com `nullif(current_setting('app.tenant_id', true), '')::uuid`; grants para `app_user`. A parte manual vai depois de `--> statement-breakpoint`. Down em `migrations/down/0005_profiles_templates.sql` | `packages/db/src/schema/profiles.ts` (novo), `packages/db/src/schema/issue-templates.ts` (novo), `packages/db/src/schema/index.ts`, `packages/db/migrations/0005_*.sql`, `packages/db/migrations/down/0005_*.sql` |
| Banco (repositórios) | `companyProfilesRepo`: `findCompanyProfile`, `upsertCompanyProfile`. `projectProfilesRepo`: `findProjectProfile`, `upsertProjectProfile`. `issueTemplatesRepo`: `listTemplates(tx, { projectId })` (padrão do tenant e, com projeto, as sobreposições), `findTemplate`, `insertTemplate`, `updateTemplateFields` (`version = version + 1` no próprio `UPDATE`), `deleteTemplate`. A existência e o arquivamento do projeto vêm do `projectsRepo.findProject` que já existe | `packages/db/src/repositories/company-profiles.ts`, `project-profiles.ts`, `issue-templates.ts` (novos), `packages/db/src/index.ts` |
| Integrations | `missingMarkdownSections` ignora blocos `<!-- ... -->` (na mesma linha ou em várias) antes de decidir se a seção tem conteúdo. Nenhuma interface muda; o adapter Jira e o fake já chamam essa função | `packages/integrations/src/issue-tracker/template-sections.ts` |
| API | Módulo `company-profile`: `CompanyProfileController` e `CompanyProfileService`. Módulo `issue-templates`: `IssueTemplatesController` e `IssueTemplatesService`. No módulo `projects`: `ProjectProfileController` e `ProjectProfileService`. Permissões: `@RequirePermission("company_profile.manage")` no `PUT /company-profile`; `@RequirePermission("projects.manage", { projectParam: "projectId" })` no `PUT` do perfil do projeto; nos templates, o guard não enxerga o escopo (ele vem do corpo ou da linha gravada), então o service aplica a regra, como o `RepositoriesService` da 003: sem a permissão em nenhum escopo → 403 antes da validação; projeto sem acesso → 404; com acesso e sem permissão naquele escopo → 403. O 23505 do índice único vira o 409 da spec (`isUniqueViolation`). Cada gravação inclui o `DomainEvent` na mesma transação | `apps/api/src/modules/company-profile/*` (novo), `apps/api/src/modules/issue-templates/*` (novo), `apps/api/src/modules/projects/project-profile.controller.ts`, `project-profile.service.ts`, `projects.module.ts`, `apps/api/src/app.module.ts` |
| Worker | Nada | — |
| Web | Rotas `/perfil-da-empresa` e `/templates-de-tarefa`, cada uma com `page.tsx` (servidor), tela cliente e `actions.ts`. Seção **Perfil do projeto** em cada projeto da tela Projetos, num componente próprio (o `projects-screen.tsx` já tem 667 linhas), carregada ao abrir. Menu: **Perfil da empresa** para quem tem `company_profile.manage`; **Templates de tarefa** para quem tem `issue_templates.manage` em qualquer escopo (o menu ganha essa opção, porque hoje ele só confere o tenant inteiro). "Copiar modelo" usa `renderIssueTemplateModel` e `navigator.clipboard.writeText`. Quem não pode editar vê os dados só para leitura. Os três mockups vêm antes das telas | `apps/web/app/(console)/perfil-da-empresa/*`, `apps/web/app/(console)/templates-de-tarefa/*`, `apps/web/app/(console)/projetos/project-profile.tsx`, `projetos/actions.ts`, `projetos/projects-screen.tsx`, `apps/web/lib/menu.ts`, `apps/web/components/app-shell/app-shell.tsx` (ícones), `design/telas/perfil-da-empresa.html`, `design/telas/templates-de-tarefa.html`, `design/telas/projetos.html`, `design/README.md` |
| Constituição | A lista de módulos da API em §2 ganha `company-profile` e `issue-templates` | `specs/constitution.md` |
| Infra / configuração | Nenhuma variável nova | — |

### Fronteiras de import

- `packages/domain` continua sem fornecedor e sem I/O: as funções de template recebem e devolvem dados simples.
- O Drizzle aparece só em `packages/db`; a API chama os repositórios e passa a transação (`withTenant`).
- `packages/integrations` não passa a depender de `packages/domain`. A comparação de rótulo é a mesma nos dois lados (apara e põe em minúsculas) e um teste em cada pacote fixa esse comportamento.
- O console importa `@issue-pilot/domain` e `@issue-pilot/contracts`, como já faz. As constantes usadas pela página (servidor) e pela tela (cliente) ficam em arquivo sem `"use client"`.

### Formato do "Copiar modelo"

```
## Passos para reproduzir
<!-- Descreva o caminho até o erro. -->
<!-- Exemplo: 1. Abrir o extrato. 2. Filtrar por data. -->

## Critérios de aceite
```

- Uma seção por campo, na ordem do template, separadas por linha em branco.
- A ajuda e o exemplo (com o prefixo "Exemplo: ") só aparecem quando preenchidos.
- Um `-->` dentro da ajuda ou do exemplo é escrito como `-- >`, para não fechar o comentário antes da hora.
- O texto não marca quais campos são obrigatórios (a spec não pede).

## Pendências herdadas e como são atendidas

| Origem | Pendência | Como |
|---|---|---|
| 003 (spec, "Não inclui" e decisão do mockup) | Perfil do projeto fica para a 004; o `projetos.html` cobre só a parte da 003 | Seção de perfil acrescentada ao mockup e à tela Projetos |
| `design/README.md` | "Perfil da empresa" e "Templates de tarefa" estão "a fazer"; "Projetos" diz que o perfil entra na 004 | Os três mockups são criados e aprovados; a tabela do README é atualizada |
| 001 (`RF-001`, "RLS em todas as tabelas de negócio") | Toda tabela nova entra no esquema do cenário e no teste de isolamento | As três tabelas entram nos exemplos de `RF-001` e em `BUSINESS_TABLES` de `packages/db/tests/isolation.test.ts` |
| 002 (`validateTemplate` e `missingMarkdownSections`) | A leitura por seções é a base do template no Jira | Ajuste dos comentários (decisão de 2026-12-06); a assinatura de `validateTemplate` não muda |
| 010 (spec, ainda não aprovada) | Lê o template do tipo e o perfil da empresa para a DoR | `listTemplates` com `projectId` e `resolveEffectiveTemplates` já entregam o template efetivo; nada da 010 é implementado aqui |
| 008 (spec, ainda não aprovada) | Checa o perfil do projeto e os templates por tipo | Os dados ficam disponíveis pelos repositórios; nenhuma checagem é implementada aqui |
| 013 (spec, ainda não aprovada) | Usa a convenção de branch do perfil, com padrão `feat/{issueKey}-{slug}` | O campo é gravado como informado; o valor padrão quando nulo é assunto da 013 |

Nenhuma outra feature deixou pendência para a 004 nos Registros dos `tasks.md`.

## Estratégia de testes

Cada teste é escrito antes da implementação e precisa falhar pelo motivo esperado.

- **Aceite, RF-007 (`tests/acceptance/RF-007-perfis.feature` + `steps/perfis.steps.ts`):**
  - "Salvar perfil da empresa": pela UI, como PO.
  - "Tech Lead não edita perfil da empresa": pela API (403 `FORBIDDEN`).
  - "Salvar perfil do projeto": pela UI, como Tech Lead restrito ao projeto.
- **Aceite, RF-008 (`tests/acceptance/RF-008-templates-de-tarefa.feature` + `steps/templates.steps.ts`):**
  - "Criar template de bug" e "Editar template gera nova versão": pela UI, conferindo a versão exibida.
  - "Template sem campos", "Chaves de campo repetidas" e "Template duplicado para o mesmo tipo e escopo": pela UI, como PO (os cenários não dizem o papel).
  - "Copiar modelo": pela UI, lendo a área de transferência (o step concede `clipboard-read` e `clipboard-write` ao contexto do navegador).
  - "Developer não edita templates": pela API (403 `FORBIDDEN`).
- **Aceite herdado:** os exemplos de `RF-001` "RLS em todas as tabelas de negócio" ganham as três tabelas.
- **e2e (`tests/e2e/perfis-templates.spec.ts`):**
  - axe sem violações sérias nas duas telas novas e na seção de perfil, nos temas claro e escuro;
  - menu por papel (PO, Tech Lead, Tech Lead restrito, Developer);
  - somente leitura para quem não pode editar;
  - sobreposição de template por projeto e volta ao padrão ao removê-la;
  - rótulo repetido mostra o texto novo;
  - projeto arquivado sem as ações de perfil e de template.
- **API (Vitest + Postgres real, `apps/api/tests/`):**
  - `company-profile.test.ts`: `GET` vazio sem linha; `PUT` cria e depois substitui; limites → 400; 403 para Tech Lead e Developer; leitura por qualquer papel; evento gravado; isolamento entre tenants.
  - `project-profile.test.ts`: `GET` vazio; `PUT` cria e substitui; 404 de outro tenant e de projeto sem acesso; 403 para PO e Developer; Tech Lead restrito só salva o próprio projeto; projeto arquivado aceito; evento com `projectId`.
  - `issue-templates.test.ts`: criar (versão 1); editar muda os campos (versão 2) e não muda nada (continua na mesma versão, sem evento); sem campos, chave repetida e rótulo repetido → 400 com o texto da spec; duplicado → 409 com o tipo no texto, inclusive por corrida (único do banco); mesmo tipo no tenant e num projeto convivem; lista sem e com `projectId`; trocar tipo ou escopo no `PUT` → 400; remover; 403 para Developer antes da validação; Tech Lead restrito cria no próprio projeto, recebe 403 no padrão do tenant e 404 em outro projeto; eventos gravados.
- **Banco (`packages/db/tests/`):**
  - isolamento RLS das três tabelas (ler, alterar e inserir cruzado; zero linhas sem tenant);
  - únicos (`company_profiles` por tenant, `project_profiles` por projeto, `issue_templates` por escopo e tipo);
  - FKs compostas (projeto e usuário de outro tenant recusados);
  - incremento de versão no `UPDATE`;
  - migração e down aplicados num banco limpo.
- **Contrato (`packages/contracts/tests/`):** `profiles-parity.test.ts` e `issue-templates-parity.test.ts` (paridade Zod ↔ OpenAPI dos oito endpoints e dos schemas), mais os casos de entrada (limites, texto vazio vira nulo, mensagens da spec). `pnpm contract:check` verde.
- **Unitários:**
  - `packages/domain`: `validateIssueTemplateFields` (os três problemas, com índice), `normalizeFieldLabel`, `issueTemplateFieldsChanged`, `resolveEffectiveTemplates`, `renderIssueTemplateModel` (com e sem ajuda e exemplo, `-->` no texto, ordem dos campos).
  - `packages/integrations`: `missingMarkdownSections` com comentário na mesma linha, em várias linhas, comentário seguido de conteúdo (conta como preenchida) e comentário sem fechar; o modelo gerado e colado sem edição devolve todas as seções obrigatórias como faltando.
  - `apps/web`: `menu.test.ts` com os dois itens novos e a visibilidade em qualquer escopo.

## Riscos e decisões

- **Dependências novas:** nenhuma. A área de transferência usa a API do navegador.
- **ADR:** nenhuma decisão muda a stack. Os dois módulos novos da API entram na lista da constituição sem ADR, como o `projects` na 003.
- **Comentário colado no Jira:** o editor do Jira pode alterar o texto colado (por exemplo, trocar `--` por travessão), e aí a leitura não reconheceria o comentário. Isso só se confirma num site real. Proposta: uma tarefa de teste manual no site Jira gratuito (colar o modelo, ler a descrição pela API e passar pela leitura de seções). Se o editor alterar o marcador, eu paro e trago o que ele gravou antes de decidir a tolerância.
- **Template antigo em tarefa já criada:** não há histórico de versões (a spec pede versionamento simples). A DoR da 010 valida sempre contra a versão atual; uma tarefa escrita com o modelo anterior pode passar a faltar seção depois da edição.
- **Remover o padrão do tenant:** os projetos sem sobreposição ficam sem template para aquele tipo. É o caso "Tipo sem template" que a 008 e a 010 já tratam.
- **Corrida na criação:** dois `POST` simultâneos para o mesmo tipo e escopo são resolvidos pelo índice único, que vira o 409.
- **Conteúdo dos perfis e templates é dado:** nada vai a modelo nesta feature. Os eventos levam só tipo, escopo, versão e nomes dos campos alterados, sem o texto digitado. Nenhum conteúdo é logado.
- **Pontos em que a spec deixa margem (valem com a aprovação deste plano; os textos são confirmados na aprovação dos mockups):**
  - `GET /issue-templates` com `projectId` devolve o template efetivo por tipo, e sem ele só o padrão do tenant (item 7 do OpenAPI);
  - papel restrito a um projeto só mexe nos templates daquele projeto; o padrão do tenant exige a permissão no tenant inteiro;
  - `issueType` e `projectId` não mudam na edição;
  - a versão só sobe quando os campos mudam; salvar sem alteração responde 200 e não grava evento;
  - os dois perfis são substituídos por inteiro a cada `PUT`, que sempre grava evento;
  - limites de tamanho e de quantidade dos itens 1, 11 e 12 do OpenAPI;
  - termos repetidos no glossário não são recusados (a spec não tem texto para isso);
  - a tela Perfil da empresa aparece no menu só para quem edita; quem abrir o endereço sem a permissão vê os dados para leitura;
  - a seção Perfil do projeto aparece para todos que enxergam o projeto, e só quem tem `projects.manage` nele edita;
  - textos fora da spec entram nos mockups com selo "proposto": rótulos dos campos dos formulários, remoção de template (confirmação e aviso), "Tipo e escopo não podem ser alterados.", nomes dos tipos, indicação de versão, origem do template ("Padrão do tenant" ou do projeto) e estados vazios.

## Adendo — perfil por repositório (decisão do Luigi em 2026-12-06, durante a execução)

Um projeto pode ter repositórios com stacks diferentes (ex. "Pagamentos" com backend em Go e front em Next), e o perfil do projeto só guarda um conjunto de comandos. O adendo acrescenta o **perfil do repositório** como sobreposição, sem desfazer o que já foi construído.

- **Regra:** o perfil do projeto continua com stack, comandos e convenções. Um repositório pode ter perfil próprio só com stack e os quatro comandos; quando tem, ele vale por inteiro no lugar da parte técnica do projeto (sem herança campo a campo). As convenções de branch, commit e PR ficam só no projeto.
- **Contrato:** `GET|PUT|DELETE /repositories/{repositoryId}/profile` e os schemas `RepositoryProfile` (com `source: project | repository`) e `RepositoryProfileInput`. O `GET` devolve o perfil efetivo. Modelo de dados com `repository_profiles` e os eventos `repository_profile.updated` e `repository_profile.removed`. Glossário com "Perfil do repositório".
- **Domínio:** `resolveRepositoryProfile(projectProfile, repositoryProfile)` → perfil efetivo com a origem; `repositoryProfileChanges` para o payload do evento.
- **Banco:** migração nova `0006_repository_profiles` (a `0005` já estava aplicada no banco local; uma migração nova evita desfazê-la). Tabela com `tenant_id`, único `(tenant_id, repository_id)`, FK composta para `repositories` com `ON DELETE CASCADE`, RLS no padrão `nullif(...)`, down e teste de isolamento. `repositoryProfilesRepo`: `findRepositoryProfile`, `upsertRepositoryProfile`, `deleteRepositoryProfile`.
- **API:** `RepositoryProfileController` e `RepositoryProfileService` no módulo `projects`. Leitura para quem enxerga o projeto do repositório (404 sem acesso); escrita com `projects.manage` no projeto do repositório, conferida no service como no desvínculo da 003 (404 sem acesso, 403 sem permissão), com `anyScope` no guard.
- **Web:** dentro da seção Perfil do projeto, a lista dos repositórios com a origem do perfil de cada um, "Personalizar perfil", "Editar perfil do repositório" e "Usar o perfil do projeto". Os perfis são carregados ao abrir a seção.
- **Testes:** paridade do contrato; isolamento, único e cascata no banco; API (efetivo com e sem perfil próprio, substituição total, remoção idempotente, permissões, projeto arquivado, eventos, desvínculo apaga o perfil); unidade do domínio; cenário de aceite "Repositório com perfil próprio"; e2e de voltar ao perfil do projeto.
- **Pendências para outras features:** a 008 (checagem do comando de teste e comandos executáveis) e a 013 passam a ler o perfil efetivo do repositório. Fica anotado nas specs delas quando forem aprovadas.
- **Riscos:** um repositório com perfil próprio vazio fica sem comando de teste mesmo que o projeto tenha um; é a consequência de não herdar campo a campo, e a tela avisa.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (domínio sem fornecedor; ORM só em `packages/db`; os módulos `company-profile` e `issue-templates` vão ser acrescentados à lista)
- [x] Contrato atualizado antes do código (Fase A)
- [x] Testes de aceite antes da implementação
- [x] Sem segredos no código; nenhuma variável nova
