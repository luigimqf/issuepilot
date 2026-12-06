# Feature 004 — Perfil da empresa, perfil do projeto e templates de tarefa

- **Requisitos do PRD:** RF-007, RF-008
- **Status:** concluída — em 2026-12-06 (roteiro manual com o Jira real feito na T29)
- **Aprovada por / em:** Luigi, 2026-12-05

## Objetivo

Registrar as configurações estruturadas que entram em toda spec: dados e glossário da empresa, Definition of Ready e de Done, padrão de PR, perfil técnico de cada projeto (stack, comandos, convenções) e os templates de tarefa por tipo.

## Escopo

**Inclui**
- Tela **Perfil da empresa**: descrição, glossário de domínio, DoR, DoD, padrão de PR.
- Seção **Perfil do projeto** dentro da tela de Projetos: stack, comandos de teste/lint/typecheck/build, convenções de branch/commit/PR.
- **Perfil do repositório** (sobreposição): um repositório pode ter stack e comandos próprios, que substituem por inteiro a parte técnica do perfil do projeto naquele repositório; as convenções de branch/commit/PR ficam só no projeto.
- Tela **Templates de tarefa**: editor de formulário por tipo (`feature`, `bug`, `chore`, `spike`), com campos, obrigatórios, ajuda e exemplo; padrão do tenant e sobreposição por projeto.
- Versionamento simples de templates (`version` incrementa).
- Botão **Copiar modelo**: gera o texto da descrição com uma seção `## <rótulo>` por campo (ajuda e exemplo como comentário) para o PO colar no Jira.

**Não inclui**
- Validação da DoR nas tarefas (feature 010).
- Execução dos comandos do projeto para checar se são executáveis (feature 008, no plugin).

## Comportamento esperado

```gherkin
Funcionalidade: Perfis e templates

  Cenário: Salvar perfil da empresa
    Dado que sou PO
    Quando adiciono o termo "Repasse" ao glossário e o critério de DoD "Documentação atualizada"
    Então vejo "Perfil da empresa salvo."

  Cenário: Tech Lead não edita perfil da empresa
    Dado que sou Tech Lead
    Quando chamo PUT /company-profile
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Salvar perfil do projeto
    Dado que sou Tech Lead no projeto "Pagamentos"
    Quando informo stack "Node 20 + NestJS", teste "pnpm test", lint "pnpm lint", build "pnpm build"
    Então vejo "Perfil do projeto salvo."

  Cenário: Repositório com perfil próprio
    Dado que sou Tech Lead no projeto "Pagamentos"
    E "acme/payments" vinculado a "Pagamentos"
    E "acme/web" vinculado a "Pagamentos"
    Quando personalizo o perfil de "acme/web" com stack "Next.js" e teste "pnpm test"
    Então vejo "Perfil do repositório salvo."
    E "acme/web" aparece com perfil próprio e "acme/payments" com o perfil do projeto

  Cenário: Criar template de bug
    Dado que sou PO
    Quando crio o template "bug" com os campos obrigatórios "Passos para reproduzir", "Resultado esperado" e "Critérios de aceite"
    Então vejo "Template salvo."
    E o template fica na versão 1

  Cenário: Editar template gera nova versão
    Dado o template "bug" na versão 1
    Quando torno "Ambiente" obrigatório
    Então o template passa para a versão 2

  Cenário: Template sem campos
    Quando tento salvar um template sem nenhum campo
    Então vejo "Adicione ao menos um campo."

  Cenário: Chaves de campo repetidas
    Quando adiciono dois campos com a chave "criterios_aceite"
    Então vejo "Cada campo precisa de uma chave única."

  Cenário: Template duplicado para o mesmo tipo e escopo
    Dado um template "bug" no tenant
    Quando crio outro template "bug" no tenant
    Então vejo "Já existe um template para Bug neste escopo. Edite o existente."

  Cenário: Copiar modelo
    Dado o template "bug" com os campos "Passos para reproduzir" e "Critérios de aceite"
    Quando clico em "Copiar modelo"
    Então o texto copiado tem as seções "## Passos para reproduzir" e "## Critérios de aceite"
    E vejo "Modelo copiado. Cole na descrição da tarefa no Jira."

  Cenário: Developer não edita templates
    Dado que sou Developer
    Quando chamo POST /issue-templates
    Então recebo 403 com code "FORBIDDEN"
```

## Interface

- **Telas/mockups:** `design/telas/perfil-da-empresa.html`, `design/telas/templates-de-tarefa.html`, seção de perfil em `design/telas/projetos.html` (aprovados em 2026-12-06)
- **Endpoints (do contrato):** `GET|PUT /company-profile`, `GET|PUT /projects/{projectId}/profile`, `GET|PUT|DELETE /repositories/{repositoryId}/profile`, `GET|POST /issue-templates`, `PUT|DELETE /issue-templates/{templateId}`
- **Entidades afetadas:** `CompanyProfile`, `ProjectProfile`, `RepositoryProfile`, `IssueTemplate`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Título perfil | Perfil da empresa |
| Ajuda DoR | O que toda tarefa precisa ter para entrar na pipeline, além dos campos obrigatórios do template. |
| Ajuda DoD | O que precisa ser verdade para uma entrega ser considerada concluída. |
| Sucesso empresa | Perfil da empresa salvo. |
| Sucesso projeto | Perfil do projeto salvo. |
| Sucesso repositório | Perfil do repositório salvo. |
| Repositório volta ao projeto | O repositório voltou a usar o perfil do projeto. |
| Título templates | Templates de tarefa |
| Ajuda templates | Defina o que o PO precisa preencher em cada tipo de tarefa. Campos obrigatórios entram na Definition of Ready. |
| Sucesso template | Template salvo. |
| Sem campos | Adicione ao menos um campo. |
| Chave repetida | Cada campo precisa de uma chave única. |
| Rótulo repetido | Cada campo precisa de um rótulo único. |
| Duplicado | Já existe um template para {tipo} neste escopo. Edite o existente. |
| Botão copiar | Copiar modelo |
| Modelo copiado | Modelo copiado. Cole na descrição da tarefa no Jira. |

## Decisões registradas

- O template chega ao Jira como seções na descrição da tarefa, com títulos `##` iguais aos rótulos dos campos. O console oferece "Copiar modelo" para colar no Jira. Campos personalizados do Jira ficam para depois.
- O perfil do projeto não herda valores; DoR, DoD e padrão de PR vêm só do perfil da empresa.
- Só 4 tipos de tarefa no MVP: feature, bug, chore, spike.
- Mockups (Luigi, 2026-12-06): `perfil-da-empresa.html`, `templates-de-tarefa.html` e a seção de perfil em `projetos.html` são criados na primeira tarefa da fase de frontend, a partir da tabela de textos, com selo "proposto" nos textos fora da spec, e aprovados antes da implementação das telas (mesmo fluxo da 003).
- Copiar modelo (Luigi, 2026-12-06): ajuda e exemplo saem como comentário HTML (`<!-- ... -->`) logo abaixo do título `##`. A leitura das seções (`missingMarkdownSections`, da 002) passa a ignorar blocos `<!-- ... -->`: seção só com o comentário conta como vazia. O ajuste entra nesta feature.
- Rótulo único (Luigi, 2026-12-06): além da chave, o rótulo do campo é único no template, sem diferenciar maiúsculas e ignorando espaços nas pontas (a mesma comparação da leitura das seções). Texto: "Cada campo precisa de um rótulo único."
- Projeto arquivado (Luigi, 2026-12-06): a API aceita salvar o perfil e criar, editar ou remover template de projeto arquivado; a tela esconde essas ações (mesma regra do vínculo de repositório na 003).
- Perfil por repositório (Luigi, 2026-12-06, durante a execução): um projeto pode ter repositórios com stacks diferentes (ex. "Pagamentos" com backend em Go e front em Next). O perfil do projeto continua valendo para os repositórios sem perfil próprio; o repositório com perfil próprio usa a sua stack e os seus comandos no lugar dos do projeto, por inteiro (sem herança campo a campo). O mesmo padrão de sobreposição do mapeamento de status e dos templates. Projeto arquivado segue a regra do perfil do projeto. As features 008 e 013 passam a ler o perfil efetivo do repositório.
- Mockups aprovados (Luigi, 2026-12-06), com os textos "proposto" e estas decisões de tela: "Novo template" com seletor de tipo que não bloqueia tipo já existente (é assim que o 409 de duplicado aparece); no escopo de um projeto, "Personalizar neste projeto" e "Usar o padrão da empresa"; perfil do projeto como seção recolhível dentro do projeto, com edição em diálogo e a lista dos repositórios com a origem do perfil; linhas em branco do glossário e dos critérios ignoradas ao salvar, e termo sem definição recusado com "Preencha o termo e a definição.".
- Linhas de perfil (Luigi, 2026-12-06): `company_profiles` e `project_profiles` não são semeados. O `GET` devolve o perfil vazio enquanto a linha não existe e o primeiro `PUT` a cria. A frase do seed em `contracts/modelo-de-dados.md` é ajustada.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As cinco dúvidas levantadas na leitura prévia ao plano (2026-12-06) foram decididas e estão em "Decisões registradas".
