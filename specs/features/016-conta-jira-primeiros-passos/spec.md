# Feature 016 — Vínculo da própria conta do Jira e primeiros passos por papel

- **Requisitos do PRD:** RF-029, RF-030. Altera a decisão Q9 da feature 001 (RF-002).
- **Status:** aprovada
- **Aprovada por / em:** Luigi, 2026-12-14

## Problema

Relatado por Luigi em 2026-12-14, ao preparar o roteiro manual da 012.

- O `/issue-pilot:list` só traz as tarefas de quem tem `users.issue_tracker_account_id` preenchido.
- O vínculo automático depende de o Jira expor o e-mail do responsável (`resolveAssignee`, no worker). O Jira Cloud oculta o e-mail por padrão, então na prática o vínculo não acontece.
- O que sobra é o campo "Conta do Jira" na tela Usuários e papéis, que só quem tem `users.manage` (Tenant Admin) edita, digitando o id da conta (`712020:…`). O Tenant Admin costuma ser um cargo alto, que não vai fazer isso para cada pessoa.
- Quem não é Tenant Admin entra no console pela primeira vez e vê só uma saudação: nada diz o que fazer.

## Objetivo

Cada usuário vincula as próprias contas externas (hoje, a do Jira), sem depender do Admin e sem digitar id. O Admin deixa de informar qualquer dado de conta de outra pessoa. No primeiro acesso, o console mostra a cada pessoa os passos que cabem a ela, conforme o que ela pode fazer.

## Escopo

**Inclui**

- Tela **Minha conta**, para todo usuário, com a seção **Contas vinculadas** (um item por fornecedor; hoje, só o Jira): mostra a conta vinculada e permite vincular, trocar e desvincular a própria.
- Vínculo por **login na Atlassian** (P1): o usuário autoriza, o servidor lê o id da conta e confere que ela existe no site do Jira conectado ao tenant. Nenhum token do usuário fica guardado.
- **Primeiros passos** na tela Início para quem não é Tenant Admin: lista de passos calculada pelas permissões, com o estado de cada um (feito ou pendente), que some quando tudo está feito ou quando a pessoa dispensa.
- Etapa "Sua conta do Jira" para o Tenant Admin que também executa a pipeline (depois do assistente de onboarding, na mesma lista de primeiros passos).
- Texto do aviso do `/issue-pilot:list` sem conta vinculada passa a apontar para a tela Minha conta.
- O campo "Conta do Jira" e a ação "Informar conta do Jira" saem da tela Usuários e papéis; a coluna vira só leitura. `PATCH /users/{id}` deixa de aceitar a conta.
- Desativar um usuário solta as contas vinculadas dele.

**Não inclui**

- Vínculo da conta do GitHub: nenhuma feature precisa dele hoje. Quando precisar, entra como mais um item de Contas vinculadas, pelo mesmo fluxo.
- Agir no Jira em nome do usuário: comentários e transições continuam saindo pela conta da integração.
- Mudança no assistente de onboarding do tenant (feature 008).
- Bloquear o uso do console ou do CLI para quem não vinculou (P8).

## Comportamento esperado

```gherkin
Funcionalidade: Vincular a própria conta do Jira

  Cenário: Developer vincula a conta
    Dado que sou Developer, sem conta do Jira vinculada, num tenant com o Jira conectado
    Quando abro "Minha conta", clico em "Vincular conta do Jira" e autorizo na Atlassian
    Então vejo "Conta do Jira vinculada." e o nome da conta
    E as tarefas atribuídas a essa conta aparecem no /issue-pilot:list

  Cenário: Conta de outro site
    Dado que autorizei com uma conta que não existe no site do Jira conectado ao tenant
    Então vejo "Esta conta não faz parte do Jira conectado à empresa. Entre na Atlassian com a conta que você usa no trabalho."
    E nada é gravado

  Cenário: Conta já vinculada a outra pessoa
    Dado que a conta que autorizei já está vinculada a outro usuário do tenant
    Então vejo "Esta conta do Jira já está vinculada a outro usuário."
    E nada é gravado

  Cenário: Usuário cancela na Atlassian
    Quando cancelo a autorização na Atlassian
    Então volto a "Minha conta" e vejo "Vínculo cancelado. Nada foi alterado."

  Cenário: Jira não conectado
    Dado um tenant sem o Jira conectado
    Quando abro "Minha conta"
    Então vejo "O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações." e o botão de vincular fica desativado

  Cenário: Trocar a conta
    Dado que tenho uma conta vinculada
    Quando clico em "Trocar conta" e autorizo com outra conta do mesmo site
    Então a nova conta substitui a anterior

  Cenário: Desvincular
    Dado que tenho uma conta vinculada
    Quando clico em "Desvincular" e confirmo
    Então vejo "Conta do Jira desvinculada." e o /issue-pilot:list volta a avisar que falta o vínculo

  Cenário: Admin não informa conta de ninguém
    Dado que sou Tenant Admin
    Quando abro "Usuários e papéis"
    Então vejo se cada usuário tem a conta do Jira vinculada, sem poder editá-la
    E um PATCH /users/{id} com a conta do Jira é recusado com 400

  Cenário: Desativar solta os vínculos
    Dado Ana com a conta do Jira vinculada
    Quando o Tenant Admin desativa Ana
    Então a conta deixa de estar vinculada a Ana e outro usuário pode vinculá-la

  Cenário: Volta forjada
    Dado uma chamada à volta da autorização sem o estado emitido para a minha sessão
    Então recebo erro e nada é gravado

  Cenário: Aviso do CLI aponta para a tela
    Dado que estou logado no CLI sem conta do Jira vinculada
    Quando rodo "/issue-pilot:list"
    Então vejo "Sua conta do Jira ainda não está vinculada. Vincule em {APP_URL}/minha-conta."

Funcionalidade: Primeiros passos por papel

  Cenário: Developer no primeiro acesso
    Dado que sou Developer e acabei de aceitar o convite
    Quando entro no console
    Então vejo "Primeiros passos" com: vincular a conta do Jira, instalar o plugin e fazer login no CLI, conferir o repositório com /issue-pilot:doc

  Cenário: Tech Lead no primeiro acesso
    Dado que sou Tech Lead
    Quando entro no console
    Então vejo os passos do Developer e mais: conhecer as regras do projeto, conhecer Aprovações pendentes

  Cenário: PO no primeiro acesso
    Dado que sou PO
    Quando entro no console
    Então vejo: conferir os templates de tarefa, conhecer Aprovações pendentes (mudanças de escopo)
    E não vejo os passos do CLI

  Cenário: Passo feito fica marcado
    Dado que vinculei a conta do Jira
    Quando volto ao Início
    Então o passo "Vincular a conta do Jira" aparece como feito

  Cenário: Dispensar
    Quando clico em "Dispensar" nos primeiros passos
    Então a lista não aparece mais para mim

  Cenário: Tenant Admin durante o onboarding
    Dado que sou Tenant Admin e o onboarding do tenant não terminou
    Quando entro no console
    Então vejo o assistente de onboarding, e não os primeiros passos

  Cenário: Usuário com mais de um papel
    Dado que sou Tech Lead e PO
    Então vejo a união dos passos, sem repetição
```

### Passos e de onde vem cada um (proposta, P4)

| Passo | Quem vê | "Feito" quando |
|---|---|---|
| Vincular a conta do Jira | quem tem `pipeline.execute` em algum projeto | `issue_tracker_account_id` preenchido |
| Instalar o plugin e fazer login no CLI | quem tem `pipeline.execute` | existe token de CLI ativo do usuário |
| Conferir o repositório com `/issue-pilot:doc` | quem tem `pipeline.execute` | informativo (a pessoa marca) |
| Conhecer as regras do projeto | quem tem `rules.manage` em algum escopo | informativo |
| Conferir os templates de tarefa | quem tem `issue_templates.manage` em algum escopo | informativo |
| Conhecer Aprovações pendentes | quem tem `overrides.approve` ou `scope_changes.approve` | informativo |

Os passos saem das permissões efetivas, como o menu, e não do nome do papel.

## Interface

- **Telas/mockups:** a criar e aprovar antes do frontend (P6): `design/telas/minha-conta.html` e o bloco "Primeiros passos" em `design/telas/inicio.html` (ou no mockup do Início que existir).
- **Endpoints (a entrar no contrato no plano):**
  - `GET /me/linked-accounts` (um item por fornecedor, com o nome da conta)
  - `POST /me/linked-accounts/{provider}/link` (devolve a URL de autorização)
  - `GET /me/linked-accounts/{provider}/callback` (volta do fornecedor)
  - `DELETE /me/linked-accounts/{provider}`
  - `PATCH /users/{id}` perde `issueTrackerAccountId`
  - `GET /me/first-steps` e `POST /me/first-steps/dismiss`
- **Entidades afetadas:** `User` (colunas novas para a dispensa dos primeiros passos e para os passos informativos marcados); eventos `user.issue_tracker_account_linked` (agora também com ator `user`) e `user.issue_tracker_account_unlinked`.
- **Configuração fora do código:** o app OAuth da Atlassian precisa da API "User identity" com o escopo `read:me` e de mais uma URL de volta. Passo manual no painel da Atlassian, a detalhar no roteiro.

## Textos da interface

Todos propostos; a aprovação é junto com o mockup.

| Onde | Texto |
|---|---|
| Item do menu | Minha conta |
| Título da seção | Contas vinculadas |
| Item | Jira |
| Coluna em Usuários e papéis | Conta do Jira: Vinculada · Não vinculada |
| Sem conta | Nenhuma conta do Jira vinculada. Sem ela, suas tarefas não aparecem no /issue-pilot:list. |
| Botão principal | Vincular conta do Jira |
| Com conta | Vinculada a {nome no Jira} |
| Ações | Trocar conta · Desvincular |
| Sucesso | Conta do Jira vinculada. |
| Desvinculada | Conta do Jira desvinculada. |
| Conta de outro site | Esta conta não faz parte do Jira conectado à empresa. Entre na Atlassian com a conta que você usa no trabalho. |
| Conta em uso | Esta conta do Jira já está vinculada a outro usuário. |
| Cancelado | Vínculo cancelado. Nada foi alterado. |
| Jira não conectado | O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações. |
| Aviso do CLI (substitui o da 010) | Sua conta do Jira ainda não está vinculada. Vincule em {APP_URL}/minha-conta. |
| Título dos primeiros passos | Primeiros passos |
| Dispensar | Dispensar |
| Tudo feito | Tudo pronto. Você já pode usar o Issue-Pilot. |

## Decisões registradas

Aprovadas por Luigi em 2026-12-14 (recomendações de P1 a P9, com uma mudança dele: a regra geral abaixo).

- **Regra geral (Luigi):** todo vínculo de conta externa de um usuário é feito pelo próprio usuário, em Minha conta, pelo login no fornecedor. O Admin não informa nenhum dado de conta de outro usuário: em Usuários e papéis ele só convida, muda papéis, desativa e reativa. Vale para o Jira agora e para qualquer vínculo que uma feature futura precisar.
- **Consequências da regra geral:**
  - o campo "Conta do Jira" e a ação "Informar conta do Jira" saem da tela Usuários e papéis; a coluna fica, só para leitura ("Vinculada" ou "Não vinculada"), sem o id;
  - `PATCH /users/{id}` deixa de aceitar `issueTrackerAccountId`; o cenário "Admin informa a conta do Jira" da feature 001 é substituído pelos desta feature;
  - a tela Minha conta tem a seção "Contas vinculadas", com um item por fornecedor; o modelo e as rotas são por fornecedor (`/me/linked-accounts/{provider}`), hoje só com `jira`;
  - como o Admin não desfaz vínculo, desativar um usuário solta as contas vinculadas dele (senão a conta ficaria presa a quem saiu);
  - o vínculo automático por e-mail, feito pelo sistema quando o Jira expõe o e-mail, continua: não é dado informado pelo Admin.
- **P1:** login na Atlassian (OAuth, escopo `read:me`); o servidor lê o id, confere no site do tenant com o token da integração e descarta o token do usuário.
- **P2:** feature 016, feita depois do merge da 012 e antes da 013.
- **P3 (mudada pela regra geral):** nenhuma feature planejada precisa hoje de vínculo do GitHub por usuário (na 014 o revisor não precisa ser usuário). A tela e o modelo já nascem por fornecedor; quando um vínculo do GitHub for necessário, entra como mais um item, pelo mesmo fluxo.
- **P4:** passos da tabela "Passos e de onde vem cada um". O Auditor não tem passo até a 015.
- **P5:** RF-029 e RF-030 criados em `specs/product.md`; regra de negócio do RF-002 reescrita.
- **P6:** o mockup é a primeira tarefa do frontend, com parada para aprovação.
- **P7 (mudada pela regra geral):** só o próprio usuário vincula, troca e desvincula.
- **P8:** nada é bloqueado; passo pendente no Início e aviso no CLI.
- **P9:** o e-mail de convite não muda.

## Perguntas em aberto

- (nenhuma)
