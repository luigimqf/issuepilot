# Feature 003 — Projetos e repositórios

- **Requisitos do PRD:** RF-004
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Permitir que Admin e Tech Lead criem projetos ligados a um projeto do Jira, vinculem repositórios do GitHub e vejam se cada repositório tem um `CLAUDE.md` válido.

## Escopo

**Inclui**
- CRUD de projetos (criar, editar, arquivar) com `issueTrackerProjectKey` (a tabela `projects` já existe desde a 001).
- Listagem de repositórios disponíveis no GitHub conectado e vínculo/desvínculo com o projeto.
- Leitura do `CLAUDE.md` do branch padrão via `GitProvider.getFile` e cálculo de `claude_md_status` (`missing`, `invalid`, `valid`) com seções faltando; revalidação no push ao branch padrão.
- Tela **Projetos e repositórios**.
- Filtragem de projetos por acesso (atribuição no tenant ou no projeto).
- Ao criar um projeto, mudar sua `issueTrackerProjectKey` ou arquivá-lo, acionar a sincronização do webhook do Jira da feature 002 (filtro `project IN (<chaves dos projetos mapeados>)`).
- Reconciliação do webhook do Jira (pendência da 002, decidida em 2026-12-05): uma sincronização que falhe (Jira fora, token renovado no meio) precisa ser refeita depois, por exemplo por um job diário que chame a sincronização para as integrações conectadas cujo filtro registrado difere dos projetos mapeados. Hoje o job `jira.webhooks.refresh` só renova webhooks que já existem.
- Seletor de projeto na tela **Mapeamento de status** (a sobreposição por projeto já existe na API desde a 002).

**Não inclui**
- Perfil do projeto (feature 004).
- Validação de conflito entre `CLAUDE.md` e regras (feature 008).
- Geração assistida do `CLAUDE.md` (feature 008).

## Comportamento esperado

```gherkin
Funcionalidade: Projetos e repositórios

  Cenário: Criar projeto
    Dado que sou Tech Lead
    Quando crio o projeto "Pagamentos" com a chave Jira "PAG"
    Então vejo "Projeto criado."
    E o projeto aparece na lista

  Cenário: Nome duplicado
    Dado o projeto "Pagamentos"
    Quando crio outro projeto "Pagamentos"
    Então vejo "Já existe um projeto com este nome."

  Cenário: Chave Jira já usada
    Dado o projeto "Pagamentos" com a chave "PAG"
    Quando crio "Pagamentos 2" com a chave "PAG"
    Então vejo "Esta chave do Jira já está ligada ao projeto Pagamentos."

  Cenário: Vincular repositório com CLAUDE.md válido
    Dado o GitHub conectado e "acme/payments" com CLAUDE.md contendo as seções obrigatórias
    Quando vinculo "acme/payments" ao projeto "Pagamentos"
    Então o repositório aparece com o selo "CLAUDE.md válido"

  Cenário: Repositório sem CLAUDE.md
    Dado "acme/legacy" sem CLAUDE.md na raiz
    Quando vinculo "acme/legacy"
    Então o repositório aparece com "CLAUDE.md ausente" como pendência bloqueante

  Cenário: CLAUDE.md incompleto
    Dado "acme/web" com CLAUDE.md sem a seção de exemplos de referência
    Quando vinculo "acme/web"
    Então o repositório aparece com "CLAUDE.md incompleto: faltam Exemplos de referência"

  Cenário: Push corrige o CLAUDE.md
    Dado "acme/legacy" com "CLAUDE.md ausente"
    Quando alguém faz push de um CLAUDE.md válido no branch padrão
    Então o repositório passa a "CLAUDE.md válido" sem ação manual

  Cenário: Repositório já vinculado a outro projeto
    Dado "acme/payments" vinculado a "Pagamentos"
    Quando tento vinculá-lo a "Checkout"
    Então vejo "Este repositório já está vinculado ao projeto Pagamentos."

  Cenário: GitHub não conectado
    Dado que o GitHub não está conectado
    Quando abro "Vincular repositório"
    Então vejo "Conecte o GitHub para vincular repositórios." com link para Integrações

  Cenário: Developer vê só projetos com acesso
    Dado que sou Developer com papel só em "Pagamentos"
    Quando listo os projetos
    Então vejo apenas "Pagamentos"

  Cenário: Developer não cria projeto
    Dado que sou Developer
    Quando chamo POST /projects
    Então recebo 403 com code "FORBIDDEN"
```

## Interface

- **Telas/mockups:** `design/telas/projetos.html` (a criar)
- **Endpoints (do contrato):** `GET|POST /projects`, `GET|PATCH /projects/{projectId}`, `GET|POST /projects/{projectId}/repositories`, `DELETE /repositories/{repositoryId}`, `GET /integrations/git/repositories`
- **Entidades afetadas:** `Project`, `Repository`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Botão principal | Novo projeto |
| Campo chave Jira (ajuda) | A chave que aparece antes do número das tarefas no Jira, por exemplo PAG em PAG-42. |
| Botão vincular | Vincular repositório |
| Sucesso | Projeto criado. |
| Selo válido | CLAUDE.md válido |
| Selo ausente | CLAUDE.md ausente |
| Selo incompleto | CLAUDE.md incompleto: faltam {seções} |
| GitHub ausente | Conecte o GitHub para vincular repositórios. |
| Já vinculado | Este repositório já está vinculado ao projeto {projeto}. |

## Decisões registradas

- D11: seções do `CLAUDE.md` detectadas por títulos `##` fixos do template do plugin (sem diferenciar maiúsculas): "Arquitetura e pastas", "Padrões de código e nomenclatura", "Bibliotecas aprovadas e proibidas", "Como rodar testes, lint e build", "Convenções de branch, commit e PR", "Exemplos de referência".
- Revalidação do `CLAUDE.md` por webhook de push no branch padrão (GitHub App) e sob demanda (`POST /repositories/{id}/claude-md-check`).

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
