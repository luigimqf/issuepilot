# Feature 004 — Perfil da empresa, perfil do projeto e templates de tarefa

- **Requisitos do PRD:** RF-007, RF-008
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Registrar as configurações estruturadas que entram em toda spec: dados e glossário da empresa, Definition of Ready e de Done, padrão de PR, perfil técnico de cada projeto (stack, comandos, convenções) e os templates de tarefa por tipo.

## Escopo

**Inclui**
- Tela **Perfil da empresa**: descrição, glossário de domínio, DoR, DoD, padrão de PR.
- Seção **Perfil do projeto** dentro da tela de Projetos: stack, comandos de teste/lint/typecheck/build, convenções de branch/commit/PR.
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

- **Telas/mockups:** `design/telas/perfil-da-empresa.html`, `design/telas/templates-de-tarefa.html`, seção de perfil em `design/telas/projetos.html` (a criar)
- **Endpoints (do contrato):** `GET|PUT /company-profile`, `GET|PUT /projects/{projectId}/profile`, `GET|POST /issue-templates`, `PUT|DELETE /issue-templates/{templateId}`
- **Entidades afetadas:** `CompanyProfile`, `ProjectProfile`, `IssueTemplate`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Título perfil | Perfil da empresa |
| Ajuda DoR | O que toda tarefa precisa ter para entrar na pipeline, além dos campos obrigatórios do template. |
| Ajuda DoD | O que precisa ser verdade para uma entrega ser considerada concluída. |
| Sucesso empresa | Perfil da empresa salvo. |
| Sucesso projeto | Perfil do projeto salvo. |
| Título templates | Templates de tarefa |
| Ajuda templates | Defina o que o PO precisa preencher em cada tipo de tarefa. Campos obrigatórios entram na Definition of Ready. |
| Sucesso template | Template salvo. |
| Sem campos | Adicione ao menos um campo. |
| Chave repetida | Cada campo precisa de uma chave única. |
| Duplicado | Já existe um template para {tipo} neste escopo. Edite o existente. |
| Botão copiar | Copiar modelo |
| Modelo copiado | Modelo copiado. Cole na descrição da tarefa no Jira. |

## Decisões registradas

- O template chega ao Jira como seções na descrição da tarefa, com títulos `##` iguais aos rótulos dos campos. O console oferece "Copiar modelo" para colar no Jira. Campos personalizados do Jira ficam para depois.
- O perfil do projeto não herda valores; DoR, DoD e padrão de PR vêm só do perfil da empresa.
- Só 4 tipos de tarefa no MVP: feature, bug, chore, spike.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
