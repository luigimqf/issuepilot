# Feature 015 — Tela de auditoria

- **Requisitos do PRD:** RF-025
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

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

- **Telas/mockups:** `design/telas/auditoria.html` (a criar)
- **Endpoints (do contrato):** `GET /audit-events`
- **Entidades afetadas:** `DomainEvent` (leitura)

## Textos da interface

| Onde | Texto |
|---|---|
| Título | Auditoria |
| Filtros | Tarefa · Projeto · Pessoa ou agente · Tipo de evento · Período |
| Colunas | Data e hora · Ator · Evento · Tarefa · Versão da spec · Regra citada |
| Vazio | Nenhum evento encontrado para os filtros escolhidos. |
| Ator agente | Agente: {nome} (executado por {pessoa}) |
| Rótulos de eventos (exemplos) | Estado alterado · Spec gerada · Checkpoint aprovado · Feedback enviado · Override pedido · Override decidido · Gate registrado · Regra alterada · Papel atribuído · Integração conectada |

## Decisões registradas

- Tech Lead com escopo de projeto vê os eventos dos seus projetos e os eventos de regras do tenant; eventos de usuários, integrações e configurações só para quem tem escopo no tenant inteiro.
- Eventos de auditoria retidos por 5 anos; usuário anonimizado aparece como "Usuário removido" com o mesmo id.
- Agente executado por pessoa: o MCP server envia `X-Issue-Pilot-Agent`, gravado em `actor_id` com `on_behalf_of_user_id`.
- Deixado pronto pela 012 (2026-12-14): os eventos `feedback.submitted`, `override.requested`, `override.decided` e `scope_change.decided` existem, com os ids no payload (`feedbackId`, `overrideId`, `scopeChangeId`, versões de regra e de documento) e a justificativa do `--justify` e do override. **O texto do feedback, a explicação do conflito e a nota da decisão não vão para o evento:** o cenário "vejo o texto do feedback, a regra com versão e a explicação do conflito" lê de `feedbacks` (`body`, `conflicts`), `overrides` (`explanation`, `decision_note`) e `scope_changes` pelo id do payload (`feedbacksRepo.findFeedback`, `findConflictTargets` para título e versão). O fechamento automático de pedidos irmãos tem ator `system` e `reason: sibling_denied`; `scope_change.decided` com `status: resolved_in_tracker` também é do sistema (worker da entrada).
- Deixado pronto pela 013 (2026-12-16): eventos novos `plan_task.completed`, `plan_task.reverted` e `gate.recorded` (só códigos, resultado, ciclo, iteração, commit e contagem de achados; o resumo e os achados ficam em `gate_runs`, lidos por `GET /issues/{issueKey}/gate-runs`, com `?cycle=` para os ciclos anteriores). `issue.transitioned` tem o `trigger` `gates`, com `reason` `passed`, `failed`, `limit_reached` ou `gate_error` e ator `system` (`api:gates`); `issue.comment_requested`, o `reason` `escalated`.
- Deixado pronto pela 014 (2026-12-18): eventos novos `pull_request.opened`, `pull_request.reused`, `pull_request.ready_for_review` (ator `user`), `pull_request.review_submitted`, `pull_request.merged`, `pull_request.closed` e `pull_request.reopened` (ator `webhook`, `github`), só com ids, número, commit, estado da revisão, login do revisor e link. `checkpoint.approved` passa a ter os três checkpoints (o da implementação leva `commitSha` e não vem com transição). O `feedback.submitted` de origem `reviewer` tem ator `webhook`, sem usuário: a tela precisa mostrar o login do revisor (`reviewerLogin`), que não é um usuário do tenant. `issue.transitioned` ganha os `trigger` `pull_request` (com `reason`: `merged`, `merged_outside_review` ou `pr_closed_unmerged`) e `review`; `issue.comment_requested`, o `reason` `pull_request`. O texto da revisão está em `feedbacks.body`; título e descrição do PR não são gravados.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
