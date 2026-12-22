# Feature 015 — Tela de auditoria

- **Requisitos do PRD:** RF-025
- **Status:** implementada em 2026-12-21; roteiro manual executado (Luigi) e revisão independente corrigida
- **Aprovada por / em:** Luigi, 2026-12-20

## Objetivo

Dar ao Auditor, ao Tenant Admin e ao Tech Lead uma trilha de eventos somente leitura, com filtros, mostrando quem fez o quê, quando, em qual versão da spec e com qual regra citada. Os eventos já são gravados pelas features anteriores (tabela `domain_events`, feature 001).

## Escopo

**Inclui**
- `GET /audit-events` com filtros (tarefa, projeto, ator, tipo, período) e paginação em ordem cronológica.
- Tela **Auditoria**: tabela com filtros, detalhe do evento (payload legível), links para tarefa, versão da spec e regra citada.
- Linha do tempo de uma tarefa (filtro por `issueKey`).
- Respeito ao escopo de projeto do usuário.
- Datas exibidas em America/Sao_Paulo.

**Não inclui**
- Exportação (CSV/XLSX/PDF) e dashboards (analytics, fora do MVP).

## Comportamento esperado

```gherkin
Funcionalidade: Auditoria

  Cenário: Linha do tempo de uma tarefa
    Dado que sou Auditor
    E "PAG-42" passou por spec v1, feedback recusado, override aprovado, spec v2, aprovação do CP1, gates e PR
    Quando filtro a auditoria por "PAG-42"
    Então vejo os eventos em ordem cronológica com data/hora em America/Sao_Paulo, ator, tipo, versão da spec e regra citada

  Cenário: Filtrar por tipo e período
    Quando filtro pelo tipo "override.decided" nos últimos 30 dias
    Então vejo só as decisões de override do período

  Cenário: Detalhe do evento
    Quando abro um evento "feedback.submitted" recusado
    Então vejo o texto do feedback, a regra com versão e a explicação do conflito

  Cenário: Ator agente
    Quando abro um evento gerado pelo agente "acceptance-verifier"
    Então o ator aparece como "Agente: acceptance-verifier" junto do dev que rodou o comando

  Cenário: Sem resultados
    Quando filtro por um período sem eventos
    Então vejo "Nenhum evento encontrado para os filtros escolhidos."

  Cenário: Escopo de projeto
    Dado um Tech Lead com papel só em "Pagamentos"
    Quando abre a auditoria
    Então vê apenas eventos de "Pagamentos" e eventos do tenant sem projeto que a permissão dele cobre

  Cenário: Somente leitura
    Dado que sou Auditor
    Então a tela não tem nenhuma ação de alteração

  Cenário: Sem permissão
    Dado que sou Developer
    Quando chamo GET /audit-events
    Então recebo 403 com code "FORBIDDEN"
    E o menu "Auditoria" não aparece para mim
```

## Interface

- **Telas/mockups:** `design/telas/auditoria.html` (aprovado por Luigi em 2026-12-21) e o passo novo em `design/telas/inicio.html`
- **Endpoints (do contrato):** `GET /audit-events` (lista), `GET /audit-events/{eventId}` (detalhe, P2) e `GET /audit-events/actors` (pessoas do filtro, P10)
- **Entidades afetadas:** `DomainEvent` (leitura)

## Textos da interface

| Onde | Texto |
|---|---|
| Título | Auditoria |
| Filtros | Tarefa · Projeto · Pessoa ou agente · Tipo de evento · Período |
| Colunas | Data e hora · Ator · Evento · Tarefa · Versão da spec · Regra citada |
| Vazio | Nenhum evento encontrado para os filtros escolhidos. |
| Ator agente | Agente: {nome} (executado por {pessoa}) |
| Ator sistema | Sistema |
| Ator webhook do GitHub | GitHub |
| Ator webhook do Jira | Jira |
| Ator revisor | Revisor {login} (GitHub) |
| Célula sem valor | — |
| Falha ao carregar | Não foi possível carregar a auditoria. Tente de novo. |
| Primeiros passos — passo do Auditor | Conhecer a Auditoria |
| Primeiros passos — descrição do passo | É onde fica o histórico de cada entrega: quem fez o quê e quando. |
| Primeiros passos — link do passo | Abrir Auditoria |

### Textos da tela

Aprovados por Luigi em 2026-12-21, com o mockup `design/telas/auditoria.html`.

| Onde | Texto |
|---|---|
| Subtítulo | Página de eventos registrados na plataforma. |
| Formulário dos filtros — nome | Filtros |
| Filtro sem escolha | Todos |
| Filtro de pessoa — grupo de pessoas | Pessoas |
| Filtro de pessoa — grupo de agentes | Agentes |
| Filtro de pessoa — pessoa desativada | {nome} (desativado) |
| Tipo de evento — nenhuma opção | Nenhum tipo encontrado. |
| Período — início | De |
| Período — fim | Até |
| Ordem — rótulo | Ordem |
| Ordem — mais novo primeiro | Novo - antigo |
| Ordem — mais antigo primeiro | Antigo - novo |
| Ordem — dica do botão | Inverter a ordem |
| Botão do filtro | Filtrar |
| Link para tirar os filtros | Limpar filtros |
| Contagem — um | 1 evento |
| Contagem — vários | {n} eventos |
| Ordem sem tarefa — mais novo primeiro | Do mais novo para o mais antigo |
| Ordem sem tarefa — mais antigo primeiro | Do mais antigo para o mais novo |
| Ordem com tarefa — mais antigo primeiro | Linha do tempo de {tarefa}: do mais antigo para o mais novo |
| Ordem com tarefa — mais novo primeiro | Linha do tempo de {tarefa}: do mais novo para o mais antigo |
| Coluna do link | Detalhes |
| Link da linha | Ver detalhes |
| Link da linha — nome para leitor de tela | Ver detalhes de {evento}, {data} |
| Chave da tarefa na linha — dica | Filtrar por {tarefa} |
| Paginação | Página {pagina} de {total} |
| Paginação — nome da navegação | Paginação |
| Página anterior | Anterior |
| Próxima página | Próxima |
| Detalhe — título | Detalhe do evento |
| Detalhe — fechar | Fechar |
| Detalhe — link da tarefa | Abrir no Jira |
| Detalhe — link da revisão | Abrir no GitHub |
| Detalhe — campos do evento | Evento · Data e hora · Ator · Tarefa · Projeto · Versão da spec · Estado |
| Detalhe — bloco do feedback | Feedback |
| Detalhe — campos do feedback | Texto · Checkpoint · Resultado · Revisão |
| Detalhe — bloco dos conflitos | Conflitos |
| Detalhe — bloco do override | Override |
| Detalhe — campos do override | Situação · Conflito · Pedido por · Justificativa · Decidido por · Nota da decisão |
| Detalhe — bloco da mudança de escopo | Mudança de escopo |
| Detalhe — campos da mudança de escopo | Situação · Critérios de aceite afetados · Decidido por · Nota da decisão |
| Detalhe — bloco do gate | Gate |
| Detalhe — campos do gate | Gate · Resultado · Ciclo e iteração · Commit · Resumo · Achados |
| Detalhe — ciclo e iteração | ciclo {ciclo}, iteração {iteracao} |
| Detalhe — quem decidiu e quando | {nome}, em {data} |
| Detalhe — bloco das regras | Regras citadas |
| Detalhe — texto da regra | Texto desta versão: |
| Detalhe — bloco do payload | Dados do evento |
| Detalhe — falha ao carregar | Não foi possível carregar o evento. Tente de novo. |
| Checkpoints | Plano (checkpoint 1) · Implementação (checkpoint 2) · PR (checkpoint 3) |
| Resultado do feedback | Aceito · Recusado por conflito · Mudança de escopo · Liberado por override |
| Situação do override | Aguardando decisão · Aprovado · Negado |
| Situação da mudança de escopo | Aguardando decisão · Aprovada · Recusada · Resolvida no Jira |
| Resultado do gate | Passou · Falhou · Erro |

O filtro "Tipo de evento" é um campo de busca sobre os 68 rótulos, em ordem alfabética: mostra as opções que contêm o texto digitado, sem diferenciar maiúsculas nem acentos, e refaz a lista quando a digitação para por 150 ms (pedido do Luigi em 2026-12-21). A severidade da regra usa os rótulos da tela Regras.

Ao lado do período fica o controle "Ordem": mostra a ordem em uso e, ao ser acionado, inverte (do mais novo para o mais antigo, ou o contrário). A escolha vai no endereço (`?ordem=asc|desc`) e vale até "Limpar filtros"; sem escolha, a ordem é a padrão (mais novo primeiro; com filtro por tarefa, mais antigo primeiro). Como o resto da tela, é um link, não uma ação.

No filtro "Pessoa ou agente", a pessoa desativada continua na lista (ela tem eventos na trilha), marcada com "(desativado)" e depois das ativas.

Em "Dados do evento", o campo conhecido aparece com o nome abaixo; os demais e os identificadores, com o nome técnico. Os valores são os códigos gravados; o id de uma pessoa aparece como o nome dela.

| Campo do payload | Nome |
|---|---|
| `trigger` | Gatilho |
| `reason` | Motivo |
| `checkpoint` | Checkpoint |
| `outcome`, `result` | Resultado |
| `decision` | Decisão |
| `status` | Situação |
| `agent` | Gate |
| `cycle` | Ciclo |
| `iteration` | Iteração |
| `limit` | Limite de iterações |
| `commitSha` | Commit |
| `number` | Número do PR |
| `reviewerLogin` | Revisor |
| `reviewUrl` | Link da revisão |
| `state` | Estado |
| `version` | Versão |
| `roleKey` | Papel |
| `provider` | Fornecedor |
| `justification`, `warningJustification` | Justificativa |
| `affectedAcceptanceCriteria` | Critérios de aceite afetados |
| `fullName` | Repositório |
| `missingFields` | Campos faltando |
| `code` | Tarefa do plano |
| `error` | Erro |
| `labels` | Labels |
| `changes`, `changed`, `changedFields` | Campos alterados |
| `scope`, `scopeType` | Escopo |
| `severity` | Severidade |
| `category` | Categoria |
| `issueType` | Tipo de tarefa |
| `docType` | Tipo de documento |
| `userId` | Pessoa |
| `requestedBy` | Pedido por |
| `decidedBy` | Decidido por |
| `approverId` | Aprovado por |

### Rótulos dos eventos

Aprovados por Luigi em 2026-12-20 (P7). Tipo fora desta tabela aparece na tela com o próprio código.

| Tipo | Rótulo |
|---|---|
| `tenant.created` | Empresa criada |
| `tenant.status_changed` | Situação da empresa alterada |
| `tenant.settings_updated` | Configurações da pipeline alteradas |
| `invitation.created` | Convite enviado |
| `invitation.revoked` | Convite revogado |
| `invitation.accepted` | Convite aceito |
| `role.assigned` | Papel atribuído |
| `role.unassigned` | Papel removido |
| `user.deactivated` | Usuário desativado |
| `user.reactivated` | Usuário reativado |
| `user.issue_tracker_account_linked` | Conta do Jira vinculada |
| `user.issue_tracker_account_unlinked` | Conta do Jira desvinculada |
| `user.issue_tracker_account_updated` | Conta do Jira informada |
| `cli_token.issued` | Dispositivo conectado |
| `cli_token.revoked` | Dispositivo revogado |
| `integration.connected` | Integração conectada |
| `integration.disconnected` | Integração desconectada |
| `integration.status_changed` | Situação da integração alterada |
| `status_mapping.updated` | Mapeamento de status alterado |
| `project.created` | Projeto criado |
| `project.updated` | Projeto alterado |
| `project.archived` | Projeto arquivado |
| `project.unarchived` | Projeto reativado |
| `repository.linked` | Repositório vinculado |
| `repository.unlinked` | Repositório desvinculado |
| `repository.claude_md_checked` | CLAUDE.md verificado |
| `company_profile.updated` | Perfil da empresa alterado |
| `project_profile.updated` | Perfil do projeto alterado |
| `repository_profile.updated` | Perfil do repositório alterado |
| `repository_profile.removed` | Perfil do repositório removido |
| `issue_template.created` | Template de tarefa criado |
| `issue_template.updated` | Template de tarefa alterado |
| `issue_template.deleted` | Template de tarefa excluído |
| `rule.version_created` | Regra alterada |
| `rule.approved` | Regra aprovada |
| `rule.rejected` | Regra sugerida recusada |
| `rule.archived` | Regra arquivada |
| `knowledge.document_uploaded` | Documento enviado |
| `knowledge.document_indexed` | Documento indexado |
| `knowledge.document_ingestion_failed` | Indexação do documento falhou |
| `knowledge.document_archived` | Documento arquivado |
| `issue.imported` | Tarefa importada |
| `issue.intake_skipped` | Tarefa não importada |
| `issue.dor_validated` | Definition of Ready validada |
| `issue.opt_in_label_removed` | Label issue-pilot removida |
| `issue.transitioned` | Estado alterado |
| `issue.external_synced` | Status sincronizado com o Jira |
| `issue.external_sync_failed` | Sincronização com o Jira falhou |
| `issue.external_change_detected` | Alteração detectada no Jira |
| `issue.comment_requested` | Comentário pedido |
| `issue.comment_posted` | Comentário publicado |
| `issue.comment_failed` | Comentário não publicado |
| `spec.version_created` | Spec gerada |
| `checkpoint.approved` | Checkpoint aprovado |
| `feedback.submitted` | Feedback enviado |
| `override.requested` | Override pedido |
| `override.decided` | Override decidido |
| `scope_change.decided` | Mudança de escopo decidida |
| `plan_task.completed` | Tarefa do plano concluída |
| `plan_task.reverted` | Tarefa do plano revertida |
| `gate.recorded` | Gate registrado |
| `pull_request.opened` | PR aberto |
| `pull_request.reused` | PR reaproveitado |
| `pull_request.ready_for_review` | PR pronto para revisão |
| `pull_request.review_submitted` | Revisão do PR recebida |
| `pull_request.merged` | PR mergeado |
| `pull_request.closed` | PR fechado sem merge |
| `pull_request.reopened` | PR reaberto |

## Decisões registradas

- Tech Lead com escopo de projeto vê os eventos dos seus projetos e os eventos de regras do tenant; eventos de usuários, integrações e configurações só para quem tem escopo no tenant inteiro.
- Eventos de auditoria retidos por 5 anos; usuário anonimizado aparece como "Usuário removido" com o mesmo id.
- Agente executado por pessoa: o MCP server envia `X-Issue-Pilot-Agent`, gravado em `actor_id` com `on_behalf_of_user_id`.
- Deixado pronto pela 012 (2026-12-14): os eventos `feedback.submitted`, `override.requested`, `override.decided` e `scope_change.decided` existem, com os ids no payload (`feedbackId`, `overrideId`, `scopeChangeId`, versões de regra e de documento) e a justificativa do `--justify` e do override. **O texto do feedback, a explicação do conflito e a nota da decisão não vão para o evento:** o cenário "vejo o texto do feedback, a regra com versão e a explicação do conflito" lê de `feedbacks` (`body`, `conflicts`), `overrides` (`explanation`, `decision_note`) e `scope_changes` pelo id do payload (`feedbacksRepo.findFeedback`, `findConflictTargets` para título e versão). O fechamento automático de pedidos irmãos tem ator `system` e `reason: sibling_denied`; `scope_change.decided` com `status: resolved_in_tracker` também é do sistema (worker da entrada).
- Deixado pronto pela 013 (2026-12-16): eventos novos `plan_task.completed`, `plan_task.reverted` e `gate.recorded` (só códigos, resultado, ciclo, iteração, commit e contagem de achados; o resumo e os achados ficam em `gate_runs`, lidos por `GET /issues/{issueKey}/gate-runs`, com `?cycle=` para os ciclos anteriores). `issue.transitioned` tem o `trigger` `gates`, com `reason` `passed`, `failed`, `limit_reached` ou `gate_error` e ator `system` (`api:gates`); `issue.comment_requested`, o `reason` `escalated`.
- Deixado pronto pela 014 (2026-12-18): eventos novos `pull_request.opened`, `pull_request.reused`, `pull_request.ready_for_review` (ator `user`), `pull_request.review_submitted`, `pull_request.merged`, `pull_request.closed` e `pull_request.reopened` (ator `webhook`, `github`), só com ids, número, commit, estado da revisão, login do revisor e link. `checkpoint.approved` passa a ter os três checkpoints (o da implementação leva `commitSha` e não vem com transição). O `feedback.submitted` de origem `reviewer` tem ator `webhook`, sem usuário: a tela precisa mostrar o login do revisor (`reviewerLogin`), que não é um usuário do tenant. `issue.transitioned` ganha os `trigger` `pull_request` (com `reason`: `merged`, `merged_outside_review` ou `pr_closed_unmerged`) e `review`; `issue.comment_requested`, o `reason` `pull_request`. O texto da revisão está em `feedbacks.body`; título e descrição do PR não são gravados.

- Decisões de 2026-12-20 (P1 a P9, detalhadas em "Perguntas em aberto" e na ADR-0019): mockup na primeira tarefa do frontend; rota de detalhe `GET /audit-events/{eventId}`, e `audit.read` lê os textos citados pelo evento; a chave da tarefa filtra a linha do tempo e o detalhe traz o link do Jira, a versão da spec aparece só como número e a regra citada aparece com título, versão e texto no detalhe; eventos de projeto e de repositório contam para o escopo de projeto (coluna `project_id` daqui em diante, `payload.projectId` nas linhas antigas) e, sem projeto, quem tem escopo só de projeto vê apenas `rule.*`; lista do mais novo para o mais antigo, e do mais antigo para o mais novo com filtro por tarefa; "Usuário removido" e o expurgo de 5 anos ficam fora desta feature (pendência de lançamento); rótulo para todo tipo de evento; o filtro por pessoa inclui o que um agente fez em nome dela; passo "Conhecer a Auditoria" nos primeiros passos de quem tem `audit.read`.
- Decisões de 2026-12-21 (Luigi): mockup, textos da tela, descrição do passo do Auditor e o campo `people` do detalhe aprovados; o filtro "Tipo de evento" é um campo de busca sobre as opções, com espera depois da digitação; os 68 tipos continuam na tela (a lista foi revisada e nenhum foi tirado); as pessoas do filtro "Pessoa ou agente" vêm de uma rota nova, `GET /audit-events/actors` (P10). O cargo não escolhe tipos de evento: decide a permissão `audit.read` e onde o papel foi atribuído.
- 2026-12-21 — **O que mudou na execução:**
  - O detalhe reaproveita os schemas que já existiam (`Feedback`, `Override`, `ScopeChange`, `GateRun`) em vez de campos próprios, e ganhou `people`: o nome das pessoas que o payload cita pelo id.
  - `GET /audit-events/actors` (novo): quem lê a auditoria não tem `users.manage`, então as pessoas do filtro saem da própria trilha, só com id e nome, no escopo de quem lê.
  - A lista de tipos de evento existe em três lugares (domínio, contracts e `packages/db`, que não depende do domínio), com teste de paridade.
  - Período invertido no endereço é lido na ordem certa; o fim do período inclui o dia inteiro.
  - O bloco "Mudança de escopo" do detalhe não estava no mockup: segue o desenho dos outros blocos, com os textos na tabela "Textos da tela".
  - Luigi aprovou em 2026-12-21 os textos que entraram depois do mockup: "Nenhum tipo encontrado.", "Não foi possível carregar o evento. Tente de novo." e os do bloco "Mudança de escopo".
  - O painel do detalhe fecha por link ("Fechar"), Esc ou clique fora; a tela não tem nenhum botão além de "Filtrar".
- 2026-12-21 — **Achados do roteiro manual (Luigi):**
  - Subtítulo mais genérico: "Página de eventos registrados na plataforma."
  - Controle "Ordem" ao lado do período, para alternar entre mais novo → mais antigo e mais antigo → mais novo. O período continua só com a data. Sem escolha, vale a ordem padrão (P5).
  - Pessoas desativadas apareciam no filtro "Pessoa ou agente" sem distinção: continuam na lista, marcadas com "(desativado)" e depois das ativas. `GET /audit-events/actors` passa a devolver `active`.
- 2026-12-21 — **Revisão independente (decisões do Luigi):**
  - Escopo de projeto × papéis: `role.assigned` e `role.unassigned` são eventos de usuário e ficam só para quem tem `audit.read` no tenant inteiro, mesmo quando o papel foi atribuído num projeto (o evento grava `project_id`). Vale na lista, no detalhe (404) e nas pessoas do filtro. `status_mapping.updated` de um projeto continua visível para o escopo desse projeto (é configuração do projeto, como `project.updated`).
  - Textos que estavam na tela e no mockup, mas não na tabela "Textos da tela", aprovados como estão: "Filtros", "Filtrar por {tarefa}", "Ver detalhes de {evento}, {data}", "{nome}, em {data}" e "Paginação" (nome da navegação das páginas, que não estava no mockup).
  - Conflito ou regra sem versão conhecida aparece só com o título (o sufixo "(v?)" saiu).
  - A chave da tarefa no filtro é lida em maiúsculas ("pag-42" acha "PAG-42"); número de página absurdo no endereço cai na última página.
  - "Fechar" fica no rodapé do painel do detalhe (no mockup aprovado estava no cabeçalho; mockup atualizado).
  - `eventId` acima do maior id possível responde 404, como qualquer evento que não existe. Enter no filtro "Tipo de evento" com um tipo já escolhido mantém o tipo.
- 2026-12-21 — **Segunda revisão independente:** o detalhe do evento devolve as pessoas de `Feedback`, `Override` e `ScopeChange` só com id e nome (antes saía o `User` inteiro, com e-mail); no filtro "Tipo de evento", só o movimento do mouse marca uma opção (a lista que abre debaixo do mouse parado não troca a escolha).

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Levantadas em 2026-12-20, antes do plano. Luigi aprovou as nove recomendações em 2026-12-20; valem como decisão.

- [x] **P1 — Mockup ausente.** `design/telas/auditoria.html` não existe ("a criar"). Recomendação: seguir `design/README.md` (o mockup é a primeira tarefa do frontend, com parada para aprovação), como na 012 e na 016. Período padrão da tela e forma do filtro de período ficam para o mockup.
- [x] **P2 — Detalhe do evento não cabe no contrato.** O contrato só tem `GET /audit-events`, que devolve `DomainEvent` com o payload (ids). O cenário "Detalhe do evento" pede o texto do feedback, a regra com versão e a explicação do conflito, que estão em `feedbacks`, `overrides`, `scope_changes` e `rule_versions`. Recomendação: rota nova `GET /audit-events/{eventId}` (`audit.read`, mesma regra de escopo da lista), que devolve o evento com os dados resolvidos. Consequência a confirmar: quem tem só `audit.read` passa a ler o texto do feedback (inclusive o da revisão do GitHub), a justificativa, a explicação do conflito e a nota da decisão. Em `gate.recorded`, a recomendação é mostrar também o resumo e os achados de `gate_runs` (só referências `arquivo:linha`, sem código).
- [x] **P3 — Links sem destino.** O escopo pede "links para tarefa, versão da spec e regra citada", mas o console não tem tela de tarefa nem de spec (Pipeline está fora do MVP), e a tela Regras exige `rules.manage`, que o Auditor não tem. Recomendação: tarefa → a chave filtra a linha do tempo, e o detalhe traz o link para a tarefa no Jira (`externalUrl`); versão da spec → só o número (sem link e sem o conteúdo da spec); regra citada → título, versão e texto daquela versão dentro do detalhe do evento, sem levar à tela Regras.
- [x] **P4 — Escopo de projeto × eventos gravados sem `project_id`.** (a) `project.created/updated/archived/unarchived`, `repository.linked`, `repository.unlinked` e `repository.claude_md_checked` guardam o projeto só no payload (`payload.projectId`); a coluna fica nula. Pela decisão registrada, um Tech Lead só de "Pagamentos" não veria "repositório vinculado" do próprio projeto. `domain_events` é append-only: não dá para corrigir as linhas antigas. Recomendação: esses tipos contam como eventos do projeto; os serviços passam a gravar a coluna daqui em diante, e a consulta usa `payload.projectId` para as linhas antigas desses tipos. (b) Leitura literal da decisão para eventos sem projeto: quem tem escopo só de projeto vê, além dos projetos dele, apenas `rule.*` do tenant; documentos da base, templates e perfil da empresa de escopo tenant ficam só para quem tem `audit.read` no tenant inteiro. Recomendação: manter a leitura literal.
- [x] **P5 — "Ordem cronológica" na lista paginada.** Do mais antigo para o mais novo, a primeira página da tela sem filtro mostra os eventos mais antigos do tenant. Recomendação: do mais novo para o mais antigo por padrão; do mais antigo para o mais novo quando há filtro por tarefa (linha do tempo, que é o cenário da spec); parâmetro `order` (`asc`/`desc`) no contrato.
- [x] **P6 — "Usuário removido" e retenção de 5 anos não existem no código.** Não há rotina de anonimização (nenhuma coluna marca o usuário como anonimizado) nem expurgo de eventos; o trigger de `domain_events` recusa `DELETE` até para o dono. Recomendação: as duas ficam fora da 015. A tela mostra o nome atual do usuário pelo id (é o que a anonimização trocará quando existir); o expurgo e a anonimização vão para `docs/checklist-lancamento.md` como pendência de lançamento, com ADR própria quando forem feitos.
- [x] **P7 — Rótulos de todos os eventos e dos atores que não são pessoa.** A spec traz dez rótulos "de exemplo"; o código grava 67 tipos de evento, e o `actor_id` do sistema é um nome interno (`worker:issue.sync`, `api:gates`, `platform_admin`, nulo). Recomendação: o plano traz a tabela completa tipo → rótulo para aprovação, e ela entra na spec antes do código (com teste de textos, como nas outras features); tipo fora da tabela aparece com o próprio código. Atores: `system` → "Sistema"; `webhook` → "GitHub" ou "Jira"; revisão de terceiro → "Revisor {login} (GitHub)".
- [x] **P8 — Filtro "Pessoa ou agente".** Filtrar por uma pessoa inclui o que um agente fez em nome dela (`on_behalf_of_user_id`)? Recomendação: sim. As opções do filtro são os usuários do tenant e os oito agentes; sistema e webhooks não entram no filtro.
- [x] **P9 — Primeiros passos do Auditor (pendência da 016, P4: "O Auditor não tem passo até a 015").** Esta spec não fala disso. Recomendação: passo informativo "Conhecer a Auditoria" para quem tem `audit.read` em algum escopo, com link para a tela; o texto entra na spec e no bloco de `design/telas/inicio.html` junto com o mockup. Alternativa: deixar o Auditor sem passo.
- [x] **P10 — De onde vêm as pessoas do filtro "Pessoa ou agente".** `GET /users` exige `users.manage`, que Auditor e Tech Lead não têm. Decisão de Luigi em 2026-12-21: rota nova `GET /audit-events/actors` (`audit.read`, mesma regra de escopo), que devolve só o id e o nome de quem é ator ou executou um agente nos eventos que quem lê enxerga.

Não são dúvidas, entram no plano: dez tipos de evento gravados pelo código faltam na lista de `contracts/modelo-de-dados.md` (`tenant.created`, `tenant.status_changed`, `invitation.*`, `role.unassigned`, `user.deactivated`, `user.reactivated`, `integration.status_changed`, `status_mapping.updated`); `DomainEvent` do contrato não tem quem executou o agente (`onBehalfOf`); não existe catálogo central dos tipos de evento.
