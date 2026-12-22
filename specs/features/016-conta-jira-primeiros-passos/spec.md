# Feature 016 — Vínculo da própria conta do Jira e primeiros passos por papel

- **Requisitos do PRD:** RF-029, RF-030. Altera a decisão Q9 da feature 001 (RF-003).
- **Status:** implementada em 2026-12-15; roteiro manual (T30) aprovado em 2026-12-16
- **Aprovada por / em:** Luigi, 2026-12-14; reconfirmada em 2026-12-15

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
- **Primeiros passos** na tela Início: lista de passos calculada pelas permissões (para quem tem `users.manage`, só depois do assistente de onboarding), com o estado de cada um (feito ou pendente), que some quando tudo está feito ou quando a pessoa dispensa.
- Desvincular, trocar ou desativar não tira a pessoa do lugar de responsável pelas tarefas (P11).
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

  Cenário: Desvincular mantém o responsável
    Dado que tenho a conta vinculada e sou responsável pela tarefa "PAG-42"
    Quando desvinculo a conta e a tarefa é lida de novo no Jira, com o mesmo responsável
    Então continuo responsável por "PAG-42"
    E o /issue-pilot:list não importa tarefas do Jira, mostra "PAG-42" e avisa que falta o vínculo

  Cenário: Quem desvincula não é vinculado de novo pelo e-mail
    Dado que desvinculei a minha conta e o Jira expõe o meu e-mail
    Quando uma tarefa atribuída a mim entra na pipeline
    Então continuo sem conta vinculada até vincular em "Minha conta"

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
    Então vejo "Não foi possível vincular a conta do Jira. Tente de novo." e nada é gravado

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
    Então vejo os passos do Developer e mais: conhecer as regras do projeto, conferir os templates de tarefa, conhecer Aprovações pendentes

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

  Cenário: Tenant Admin depois do onboarding
    Dado que sou Tenant Admin e o onboarding do tenant terminou
    Quando entro no console
    Então vejo: conhecer as regras do projeto, conferir os templates de tarefa, conhecer Aprovações pendentes
    E não vejo os passos do CLI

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

Os passos saem das permissões efetivas, como o menu, e não do nome do papel. A feature 015 acrescentou o passo "Conhecer a Auditoria", para quem tem `audit.read` em algum escopo (texto e regra na spec 015).

## Interface

- **Telas/mockups** (aprovados em 2026-12-15): `design/telas/minha-conta.html`, o bloco "Primeiros passos" em `design/telas/inicio.html` e `design/telas/usuarios-e-papeis.html` (coluna só leitura).
- **Endpoints (a entrar no contrato no plano):**
  - `GET /me/linked-accounts` (um item por fornecedor, com o nome da conta)
  - `POST /me/linked-accounts/{provider}/link` (devolve a URL de autorização)
  - a volta do fornecedor usa a rota que já existe, `GET /integrations/{provider}/oauth/callback` (decisão de margem do plano)
  - `DELETE /me/linked-accounts/{provider}`
  - `PATCH /users/{id}` perde `issueTrackerAccountId`
  - `GET /me/first-steps`, `POST /me/first-steps/dismiss` e `POST /me/first-steps/{step}/acknowledge`
- **Entidades afetadas:** `User` (nome da conta, saída do vínculo automático, dispensa dos primeiros passos e passos informativos marcados); `Issue` (conta do responsável no tracker, para manter o responsável sem vínculo); eventos `user.issue_tracker_account_linked` (agora também com ator `user`) e `user.issue_tracker_account_unlinked`.
- **Configuração fora do código:** o app OAuth da Atlassian precisa da API "User identity" com o escopo `read:me` (feito na T01). A URL de volta é a mesma das integrações.

## Textos da interface

Aprovados por Luigi em 2026-12-15, com os mockups (T20).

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
| Outras falhas do vínculo (P14) | Não foi possível vincular a conta do Jira. Tente de novo. |
| Jira não conectado | O Jira ainda não está conectado. Um Admin precisa conectá-lo em Integrações. |
| Aviso do CLI (substitui o da 010) | Sua conta do Jira ainda não está vinculada. Vincule em {APP_URL}/minha-conta. |
| Título dos primeiros passos | Primeiros passos |
| Dispensar | Dispensar |
| Tudo feito | Tudo pronto. Você já pode usar o Issue-Pilot. |
| Abertura de Minha conta | As contas que o Issue-Pilot usa para achar o seu trabalho. Só você pode vincular ou desvincular as suas. |
| Ajuda do botão principal | Você entra na Atlassian com a conta do trabalho. O Issue-Pilot lê só o id e o nome da conta, e não guarda o acesso. |
| Com conta, sem o nome (vínculo antigo) | Vinculada |
| Confirmação do desvínculo, título | Desvincular a conta do Jira? |
| Confirmação do desvínculo, texto | As tarefas novas atribuídas a você no Jira deixam de aparecer no /issue-pilot:list até você vincular de novo. Você continua responsável pelas que já estão no Issue-Pilot. |
| Falha ao desvincular | Não foi possível desvincular a conta do Jira. Tente de novo. |
| Falha ao carregar Minha conta (revisão de 2026-12-16, aprovado) | Não foi possível carregar as contas vinculadas. Recarregue a página. |
| Estado do passo | Feito · Pendente |
| Marcar passo informativo | Marcar como feito |
| Falha ao marcar passo (revisão de 2026-12-16, aprovado) | Não foi possível marcar o passo como feito. Tente de novo. |
| Falha ao dispensar (revisão de 2026-12-16, aprovado) | Não foi possível dispensar os primeiros passos. Tente de novo. |
| Passo — conta do Jira | Para as suas tarefas aparecerem no /issue-pilot:list. |
| Passo — plugin | Instale o plugin issue-pilot no Claude Code e rode /issue-pilot:login. |
| Passo — repositório | Rode o comando na pasta do repositório. Ele mostra o que falta configurar. |
| Passo — regras | São elas que a IA precisa seguir em cada entrega. |
| Passo — templates | Eles dizem quais campos cada tipo de tarefa precisa ter. |
| Passo — aprovações | É onde aparecem os pedidos que esperam a sua decisão. |
| Botões dos passos | Abrir Minha conta · Abrir Meus dispositivos · Abrir Regras · Abrir Templates de tarefa · Abrir Aprovações pendentes |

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

Respondidas por Luigi em 2026-12-15, na conferência da spec contra o código e as features 001, 007, 008 e 010:

- **P10:** quem desvincula a própria conta sai do vínculo automático por e-mail até vincular de novo em Minha conta. A desativação não tira a pessoa do vínculo automático.
- **P11 (decisão do Luigi, diferente da proposta):** desvincular, trocar de conta ou ser desativado **mantém** a pessoa como responsável pelas tarefas. O responsável só muda quando muda no Jira, ou quando outro usuário vincula aquela conta. Passo que precise dos dados do usuário no Jira, ou que aja por ele, **para e diz que falta a conexão**. Hoje o único passo assim é a importação do `/issue-pilot:list`: ela não roda, e o comando mostra o aviso junto com as tarefas já gravadas. Nenhum outro comando usa a conta do usuário (comentários e transições saem pela conta da integração), então nenhum outro para. A regra vale para qualquer passo futuro desse tipo.
- **P12:** vale a tabela de passos; o cenário do Tech Lead ganhou "conferir os templates de tarefa".
- **P13:** terminado o onboarding, o Tenant Admin vê os passos das permissões dele, como os demais.
- **P14:** texto único para as outras falhas do vínculo (estado forjado ou vencido, Atlassian fora do ar, integração do Jira a reconectar).

### O que mudou na execução (2026-12-15)

- **Corrida pela mesma conta na entrada de tarefas:** sem o savepoint previsto no plano. A entrada já refaz a transação em violação de unicidade, e na segunda passada acha o dono da conta.
- **`User` em outras respostas:** o responsável da tarefa e o autor do feedback usam o mesmo schema. O id da conta, que saía neles, também deixou de sair.
- **Falha ao carregar os primeiros passos:** o bloco não aparece e o resto do Início continua funcionando.
- **Falhas da tela (revisão de 2026-12-16, aprovada por Luigi):** a falha ao carregar Minha conta aparece na própria tela, e não na página de erro do Next; marcar um passo ou dispensar a lista que falham mostram o aviso dentro do bloco Primeiros passos. A falha ao desvincular continua como no mockup: o diálogo fecha e o aviso aparece na tela.
- **Limite conhecido:** quem abre `/minha-conta` pelo link do CLI sem estar logado cai no Início depois do login (o retorno livre é proibido pela armadilha da 007).
- **Conferido no roteiro manual (2026-12-16):** com o Jira real, a conta de fora do site recebe o aviso de outro site e a conta anterior continua vinculada. O adapter trata 404, conta inativa e conta que não é de pessoa como "outro site"; qualquer outra resposta vira a falha genérica.

## Perguntas em aberto

- (nenhuma)
