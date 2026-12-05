# Feature 003 — Projetos e repositórios

- **Requisitos do PRD:** RF-004
- **Status:** concluída — em 2026-12-05 (roteiro manual com GitHub e Jira reais feito na T31)
- **Aprovada por / em:** Luigi, 2026-12-05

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
- **Endpoints (do contrato):** `GET|POST /projects`, `GET|PATCH /projects/{projectId}`, `GET|POST /projects/{projectId}/repositories`, `DELETE /repositories/{repositoryId}`, `GET /integrations/git/repositories`, `POST /repositories/{repositoryId}/claude-md-check` (modo servidor), `POST /webhooks/github` (só `push`)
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
- Mockup (decidido pelo Luigi, 2026-12-05): `design/telas/projetos.html` é criado na primeira tarefa da fase de frontend, a partir da tabela de textos, e aprovado antes da implementação (fluxo do `design/README.md`). Cobre só a parte da 003; o perfil do projeto entra na 004.
- Webhook de push (decidido pelo Luigi, 2026-12-05): a 003 traz o recebimento mínimo de `POST /webhooks/github` (verificação da assinatura, `webhook_deliveries` para idempotência, função `integration_by_github_installation`) e trata só `push` no branch padrão de um repositório vinculado. Os outros eventos são ignorados. A 009 estende o endpoint para PR e Jira.
- Revalidação sob demanda (decidido pelo Luigi, 2026-12-05): a 003 implementa `POST /repositories/{id}/claude-md-check` no modo servidor (sem corpo, lê do GitHub) e põe um botão na tela, com o texto aprovado junto com o mockup. A 008 acrescenta o modo `content` (enviado pelo plugin).
- Escopo de `projects.manage` (decidido pelo Luigi, 2026-12-05): criar projeto exige a permissão no tenant inteiro. `GET /integrations/git/repositories` aceita `projects.manage` em qualquer escopo, para que um Tech Lead restrito a um projeto consiga escolher o repositório que vai vincular.
- Arquivamento (decidido pelo Luigi, 2026-12-05): nome e chave do Jira continuam únicos por tenant, incluindo os projetos arquivados; a mensagem de conflito cita o projeto arquivado. Os repositórios de um projeto arquivado continuam vinculados; para vinculá-los a outro projeto, é preciso desvincular antes. Desarquivar (`archived: false`) é permitido e também aciona a sincronização do webhook do Jira.
- Seções do `CLAUDE.md` (decidido pelo Luigi, 2026-12-05): contam só títulos de nível `##`, sem diferenciar maiúsculas; basta o título existir (a seção não precisa ter conteúdo).

## Mudanças na execução

Nenhuma muda o comportamento descrito acima; detalhes no Registro de `tasks.md`.

- Os lookups sem tenant (`integration_by_github_installation`, `jira_integrations_connected`) ficaram no `DbClient`, que roda fora de `withTenant`, e não em `integrationsRepo`.
- `POST /webhooks/github` e `GET /integrations/git/repositories` ficaram no módulo `projects`. Em `integrations`, criariam um ciclo entre os módulos.
- O vínculo grava só `repository.linked`, com o status do `CLAUDE.md` no payload. `repository.claude_md_checked` fica para as mudanças seguintes (push ou revalidação).
- Na tela, "GitHub não conectado" vem do 424 de `GET /integrations/git/repositories`, porque `GET /integrations` exige `integrations.manage`, que um Tech Lead não tem.
- Os selos "CLAUDE.md válido" e "CLAUDE.md incompleto" têm a cor na borda e no ícone, não no texto: verde e âmbar sobre branco não têm o contraste mínimo de 4,5:1.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As seis perguntas levantadas antes do plano foram decididas pelo Luigi em 2026-12-05 (ver "Decisões registradas").
