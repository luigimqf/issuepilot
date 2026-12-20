# Feature 014 — PR draft, checkpoint 3, revisão de terceiro e merge

- **Requisitos do PRD:** RF-023, RF-024
- **Status:** implementada em 2026-12-18; roteiro manual com o GitHub, o Jira e o Claude Code reais concluído e aprovado por Luigi em 2026-12-20 (T39)
- **Aprovada por / em:** Luigi, 2026-12-18

## Objetivo

Ao aprovar o CP2, a IA abre o PR como draft no GitHub, com título, descrição e checklist gerados da spec, o resultado dos gates e o link da tarefa. No CP3 o dev confere o PR e o marca pronto para revisão. Webhooks do GitHub levam a tarefa a `done` no merge. Quando o revisor pede mudanças, o pedido fica registrado e a tarefa só volta a `implementing` quando o dev roda `/issue-pilot:dev`.

## Escopo

**Inclui**
- Caso CP2 do `approve`: push da branch, `open_pull_request` (draft), `impl_review → pr_draft`.
- Comando `plugin/commands/pr.md` para nova tentativa quando a abertura falhar.
- Agente `plugin/agents/pr-writer.md` e template `plugin/templates/pr.md.template` (Q10).
- Caso CP3 do `approve`: `markReadyForReview`, `pr_draft → in_code_review`.
- Webhooks do GitHub: PR aprovado (registra), mudanças pedidas (comentários viram feedback de origem `reviewer`; a tarefa continua em `in_code_review`), mergeado (`in_code_review → done`), fechado sem merge (`in_code_review → escalated`).
- `in_code_review → implementing` pelo dev, com `/issue-pilot:dev`, depois de mudanças pedidas.
- Reaproveitamento do PR quando a tarefa volta ao CP2 depois de mudanças pedidas.
- Comentário no Jira com o link do PR.

**Não inclui**
- PR fora de draft (D7: sempre draft no MVP).

## Comportamento esperado

```gherkin
Funcionalidade: PR e revisão

  Cenário: Aprovar o CP2 abre o PR draft
    Dado "PAG-42" em "impl_review" com todos os gates bloqueantes aprovados
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a branch é enviada ao GitHub e um PR draft é aberto contra o branch padrão
    E o título segue o padrão de PR da empresa e cita "PAG-42"
    E a descrição tem resumo da spec, checklist dos ACs com evidência, resultado dos gates e link da tarefa
    E a tarefa vai para "pr_draft" e um comentário no Jira traz o link do PR
    E vejo "PR draft aberto: {url}. Confira e rode /issue-pilot:approve --id PAG-42 para pedir revisão."

  Cenário: Falha ao abrir o PR
    Dado que o GitHub recusa a criação do PR
    Quando aprovo o CP2
    Então a tarefa continua em "impl_review"
    E vejo "Não foi possível abrir o PR: {motivo}. Tente de novo com /issue-pilot:pr --id PAG-42."

  Cenário: Nova tentativa com /pr
    Dado o CP2 aprovado e o PR ainda não aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então o PR draft é aberto e a tarefa vai para "pr_draft"

  Cenário: PR já aberto
    Dado "PAG-42" com PR aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então vejo "Esta tarefa já tem um PR: {url}."

  Cenário: CP3 — pronto para revisão
    Dado "PAG-42" em "pr_draft"
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então o PR sai de draft e a tarefa vai para "in_code_review"
    E vejo "PR marcado como pronto para revisão."

  Cenário: Revisor pede mudanças
    Dado "PAG-42" em "in_code_review"
    Quando o revisor envia uma revisão "Request changes" no GitHub com 2 comentários
    Então os comentários viram um feedback de origem "reviewer", validado no servidor
    E, aceito, o feedback fica pendente de aplicação e a tarefa continua em "in_code_review"
    E o PR fica "changes_requested" e o evento registra o revisor e o link da revisão
    E o /issue-pilot:status mostra "O pedido do revisor {login} ainda não virou versão da spec. Rode /issue-pilot:dev --id PAG-42."

  Cenário: Dev atende o pedido do revisor
    Dado "PAG-42" em "in_code_review" com mudanças pedidas pelo revisor
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então a tarefa vai para "implementing" pelo dev, com um ciclo novo de gates
    E a nova versão da spec com o delta é salva antes de implementar (P1)

  Cenário: Dev sem pedido do revisor
    Dado "PAG-42" em "in_code_review" sem mudanças pedidas
    Quando rodo "/issue-pilot:dev --id PAG-42"
    Então a tarefa continua em "in_code_review"
    E vejo "PAG-42 está em revisão e o revisor não pediu mudanças. Aguarde a revisão do PR."

  Cenário: Segunda revisão antes de o dev agir
    Dado "PAG-42" em "in_code_review" com um pedido do revisor ainda sem versão
    Quando outro revisor envia "Request changes"
    Então nenhum feedback novo é criado e o status avisa da revisão nova (P5)

  Cenário: Gates sem o delta do revisor
    Dado "PAG-42" em "implementing" com o feedback do revisor ainda sem versão
    Quando a implementação tenta ir para "quality_check"
    Então a transição é recusada até o delta ser salvo

  Cenário: Pedido do revisor muda o escopo
    Dado uma revisão que altera o critério "AC-2"
    Quando o feedback do revisor é validado
    Então a tarefa continua em "in_code_review" sem delta e sem mudança de escopo aberta
    E o /issue-pilot:status mostra o aviso de mudança de critérios de aceite (P2)

  Cenário: Pedido do revisor contraria a base de conhecimento
    Dado uma revisão que contraria um trecho de um documento da base
    Quando o feedback do revisor é validado
    Então ele é recusado citando o documento, e a tarefa continua em "in_code_review" sem delta (P3)

  Cenário: Revisão fora de in_code_review
    Dado "PAG-42" em "implementing" com PR aberto
    Quando outro revisor envia "Request changes"
    Então nenhum feedback é criado, a tarefa não se move e o status avisa da revisão nova (P5)

  Cenário: Merge fora de in_code_review
    Dado "PAG-42" em "implementing" com PR aberto
    Quando o PR é mergeado
    Então a tarefa vai para "done" (P4)

  Cenário: Commits depois dos gates
    Dado "PAG-42" em "pr_draft" e um commit novo enviado à branch
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a aprovação é recusada e a tarefa continua em "pr_draft" (P6)

  Cenário: Aprovar o CP2 com feedback não aplicado
    Dado "PAG-42" em "impl_review" com um feedback aceito ainda sem versão
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a aprovação é recusada com o pedido de aplicar o feedback antes (P7)

  Cenário: Comentário do revisor fere regra
    Dado uma revisão pedindo "logar o payload completo, com CPF"
    Quando o feedback do revisor é validado
    Então ele é recusado citando a regra, e a tarefa continua em "in_code_review" sem delta
    E o /issue-pilot:status mostra "O pedido do revisor {login} conflita com a regra \"{regra}\" (v{n}). Responda ao revisor no PR."

  Cenário: Reaproveitar o PR após mudanças
    Dado "PAG-42" com PR aberto, de volta em "impl_review" depois das correções
    Quando aprovo o CP2
    Então a branch é enviada, o mesmo PR volta a draft com a descrição atualizada e a tarefa vai para "pr_draft"

  Cenário: PR fechado sem merge
    Dado "PAG-42" em "in_code_review"
    Quando o PR é fechado sem merge
    Então a tarefa vai para "escalated" com o motivo "PR fechado sem merge"

  Cenário: Merge conclui a tarefa
    Dado "PAG-42" em "in_code_review"
    Quando o PR é mergeado
    Então a tarefa vai para "done" e o status mapeado de "done" é aplicado no Jira

  Cenário: Aprovação do revisor
    Quando o revisor aprova o PR
    Então o PR fica "approved" e a tarefa continua em "in_code_review" até o merge
```

## Interface

- **Telas/mockups:** nenhuma (CLI + GitHub)
- **Endpoints (do contrato):** `POST /issues/{issueKey}/approvals`, `GET|POST /issues/{issueKey}/pull-request`, `GET /issues/{issueKey}/pull-request/context` (novo), `POST /webhooks/github`, `POST /issues/{issueKey}/spec/versions` (delta do revisor), `POST /issues/{issueKey}/transitions`
- **Entidades afetadas:** `PullRequest`, `Issue`, `Feedback`, `DomainEvent`, `WebhookDelivery`

## Textos da interface

| Onde | Texto |
|---|---|
| PR aberto | PR draft aberto: {url}. Confira e rode /issue-pilot:approve --id {key} para pedir revisão. |
| Falha | Não foi possível abrir o PR: {motivo}. Tente de novo com /issue-pilot:pr --id {key}. |
| Já existe | Esta tarefa já tem um PR: {url}. |
| CP3 | PR marcado como pronto para revisão. |
| Comentário no Jira | PR aberto para revisão: {url} |
| Pedido do revisor recusado | O pedido do revisor {login} conflita com a regra "{regra}" (v{n}). Responda ao revisor no PR. |
| Pedido do revisor muda o escopo (P2) | O pedido do revisor {login} muda os critérios de aceite {ACs}. Responda ao revisor no PR ou envie a mudança com /issue-pilot:feedback. |
| Pedido do revisor contraria documento (P3) | O pedido do revisor {login} conflita com o documento "{título}" (v{n}). Responda ao revisor no PR. |
| Revisão fora de in_code_review (P5) | Há uma revisão nova de {login} no PR: {url}. |
| Commits depois dos gates (P6) | O PR tem commits que não passaram pelos quality gates. Rode /issue-pilot:feedback ou desfaça os commits. |
| CP2 com feedback não aplicado (P7) | Há um feedback aceito que ainda não foi aplicado. Rode /issue-pilot:feedback --id {key} --apply antes de aprovar. |
| CP2 aprovado, antes do PR (só o agente lê) | Checkpoint 2 de {key} aprovado. Abra o PR com o pr-writer. |
| Abrir sem aprovar | Aprove a implementação antes: /issue-pilot:approve --id {key}. |
| Motivo: outra branch aberta | a branch {branch} não é a que está aberta nesta pasta |
| Motivo: commit diferente | o commit atual não é o que passou pelos quality gates ({sha}) |
| Motivo: push recusado | o Git recusou o envio da branch |
| Motivo: head no GitHub | a branch no GitHub não está no commit que passou pelos quality gates |
| Motivo: GitHub | o GitHub recusou a operação |
| Motivo: título | o título precisa citar {key} |
| Falha no CP3 | Não foi possível marcar o PR como pronto: {motivo}. Tente de novo com /issue-pilot:approve --id {key}. |
| /issue-pilot:pr fora do checkpoint 2 | O PR só pode ser aberto no checkpoint 2 (impl_review). |
| Próximo passo de escalated com o PR fechado | PR fechado sem merge. Rode /issue-pilot:dev --id {key} para retomar; a aprovação abre um PR novo. |
| PR fechado fora de in_code_review (P4) | O PR {url} foi fechado sem merge. A próxima aprovação do checkpoint 2 abre um PR novo. |
| Gates sem o delta do revisor (P1) | O pedido do revisor {login} ainda não virou versão da spec. Rode /issue-pilot:dev --id {key}. |
| Linha do /issue-pilot:show | Pull request: {url} ({estado}). |
| Próximo passo de in_code_review com mudanças pedidas | O revisor pediu mudanças no PR {url}. Rode /issue-pilot:dev --id {key} para atendê-las ou responda ao revisor no PR. |
| /issue-pilot:dev em in_code_review sem mudanças pedidas | {key} está em revisão e o revisor não pediu mudanças. Aguarde a revisão do PR. |

## Decisões registradas

- D7: PR sempre draft no MVP.
- D10: comentários de uma revisão "Request changes" viram um feedback de origem `reviewer` (checkpoint `pull_request`), validado no servidor; aceito, fica pendente de aplicação e gera delta quando o dev roda `/issue-pilot:dev`; recusado por regra, aparece no `/issue-pilot:status` para o dev. Nos dois casos a tarefa continua em `in_code_review` até o dev agir (2026-12-19).
- Q10: `pr-writer` entra no MVP.
- PR fechado sem merge: `in_code_review → escalated` com o motivo.
- O revisor terceiro não precisa ser usuário do Issue-Pilot.
- Depois de mudanças pedidas, o fluxo passa de novo por gates, CP2 e CP3; o `approve` do CP2 reaproveita o PR existente (push na mesma branch, PR volta a draft).
- Deixado pronto pela 007 (2026-12-08): `open_pull_request` está registrada no MCP server como ferramenta de pipeline e responde "ainda não está disponível"; a implementação entra aqui. O repositório local já é resolvido para o repositório vinculado (`RepositoryLink` em `apps/mcp-server/src/session.ts`).
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. `POST /webhooks/github` grava como `ignored` os eventos de PR de instalação conhecida e desconecta a integração em `installation.deleted`; o push continua processado na API, sem fila. Os eventos de PR entram em `GithubWebhookHandler.toDomainEvents(payload, eventType)` e em `GithubWebhooksService`; as transições de `in_code_review` são do ator `webhook`. **A fechar aqui:** a rota genérica aceita `impl_review → pr_draft` e `pr_draft → in_code_review` do dev; quando a aprovação do CP2 e do CP3 abrir e marcar o PR, elas saem da rota.
- Deixado pronto pela 010 (2026-12-10): as tarefas entram na pipeline pelo worker (`apps/worker/src/workflow/issue-intake.ts`, ADR-0013), em `ready` ou `needs_info`, com `issues.dor_result` e `dor_missing_fields`; a decisão é `planIntake` (`packages/domain/src/workflow/intake.ts`). `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status` e `POST /issues/{issueKey}/dor-validation` existem (`IssueQueryService`, módulo `workflow`), com as ferramentas `list_issues`, `get_issue` e `get_issue_status` (`apps/mcp-server/src/tools/issues.ts`) e os comandos `list`, `show` e `status`. A leitura não exige permissão: é limitada aos projetos em que o usuário tem papel. O próximo passo por estado é `issueNextStep` e a linha do status é `issueStatusLine`, em `packages/contracts/src/issues.ts`; **a preencher aqui:** `IssueDetail.pullRequest` (hoje sempre `null`), a linha "Pull request: ainda não aberto." do `get_issue` e o endereço do PR no próximo passo de `pr_draft` e `in_code_review`: `issueNextStep(issue, { pullRequestUrl })` já aceita o endereço, e `IssueQueryService.status` ainda não o passa (sem ele, os textos saem sem o endereço).
- Deixado pronto pela 011 (2026-12-11): `POST /issues/{issueKey}/approvals` existe só com `checkpoint: plan` (`SpecsService.approve`, `approvalInputSchema`); o CP3 (`pr_draft → in_code_review`) entra aqui, e a transição sai da rota genérica (`hasDedicatedRoute`). A ferramenta `approve_checkpoint` decide o que fazer pelo estado da tarefa. Os arquivos da spec ficam em `.issue-pilot/specs/<chave>/spec.md` e `plan.json` (gravados pelo `save_spec`) e entram no PR da tarefa; `specs.approved_version` diz qual versão foi aprovada no CP1.
- Deixado pronto pela 012 (2026-12-14): a tabela `feedbacks` existe (migração `0019_feedback`), com `source` (`developer`/`reviewer`), `reviewer_login`, `author_user_id` nulo para o revisor e `checkpoint = pull_request`. Nada do feedback do revisor foi implementado: o envio (`FeedbackService.submit`) só aceita o dev em `spec_review` ou `impl_review`, e as funções de aplicação (`feedbackApplications`, `planSpecSave`) tratam `pull_request` como não aplicável. O histórico (`GET /issues/{issueKey}/feedback`, `IssueDetail.feedback`, `get_issue`) já mostra qualquer feedback gravado. O julgamento de um texto de feedback é `checkFeedbackConflict` (`packages/rules`), pedido pelo job `rule_conflict.check` com `subject: feedback`.
- Deixado pronto pela 013 (2026-12-16): a aprovação do checkpoint 2 é inteira desta feature (spec 013, P5). `impl_review → pr_draft` já saiu da rota genérica (`hasDedicatedRoute`) e hoje ninguém a faz; `approve_checkpoint` em `impl_review` responde que ainda não está disponível (`GATE_MESSAGES.checkpoint2Unavailable`, a tirar aqui), e `approvalInputSchema` só aceita `plan`. O commit aprovado é o dos quatro `gate_runs` da última iteração do ciclo atual: `gateRunsOfRound` (`packages/domain/src/gates/decision.ts`) sobre `gateRunsRepo.listGateRuns(tx, issueId, { cycle: issue.gateCycle })`; é com ele que o head da branch precisa bater antes de abrir o PR. `issues.branch_name` está gravada. O relatório para a descrição do PR é `gateReportLines` (contracts), só com referências, sem código. O hook (`apps/mcp-server/src/hook/decide.ts`) libera o push em `impl_review`, `pr_draft`, `in_code_review` e `done`; a `open_pull_request` roda no MCP server e não passa por ele. `in_code_review → implementing` já zera a iteração e abre um ciclo novo. A branch ainda não foi enviada quando o `approve` roda: o push é daqui. O 0.7.0 do plugin não deve ser publicado antes desta feature: em `impl_review` o dev só consegue dar feedback.
- 2026-12-18 — plano aprovado por Luigi, com a ADR-0018, os textos de apoio (na tabela, a partir de "CP2 aprovado, antes do PR") e as decisões de margem:
  - feedback aceito do revisor não gera comentário no Jira (a revisão já está no PR);
  - o comentário "PR aberto para revisão: {url}" sai só quando um PR novo é aberto, não no reaproveitamento;
  - PR mudado à mão no GitHub (pronto, draft, título) não move a tarefa; o checkpoint 3 funciona com o PR já pronto;
  - revisão só com comentário (`commented`) ou dispensada (`dismissed`) fica `ignored`;
  - o `specVersion` dos checkpoints 2 e 3 é o da versão atual da spec;
  - o cenário "fere regra" do aceite usa uma frase que o juiz fake reconhece ("logar o CPF").
- 2026-12-18 — **O que mudou na execução:**
  - A aprovação do checkpoint 2 e a abertura do PR são dois passos (ADR-0018): o `approve` registra a aprovação e o `pr-writer` abre o PR. A aprovação fica em `issues.impl_approved_gate_cycle` e vale só no ciclo de gates em que foi dada.
  - O modelo escreve só o título e o resumo. O checklist dos critérios com a evidência, o resultado dos gates, o commit avaliado e o link da tarefa são montados pela ferramenta, a partir do que o servidor registrou.
  - `GET /issues/{issueKey}/pull-request/context` (novo) entrega ao `pr-writer` o padrão de PR, os critérios e os gates, sem ler o Jira.
  - Toda recusa da abertura traz a frase inteira "Não foi possível abrir o PR: {motivo}. …", também quando o motivo é o título sem a chave ou a branch errada.
  - PR que chegou a ser aberto no GitHub numa tentativa que não terminou (fila do comentário fora, por exemplo) é adotado pela tentativa seguinte, em vez de o GitHub recusar um segundo PR da mesma branch.
  - `Feedback` ganhou `reviewUrl` e `affectedAcceptanceCriteria` (os critérios que o pedido do revisor muda): o aviso do status precisa deles, e o revisor não gera `ScopeChange`.
  - Revisão com mudanças pedidas e sem texto nenhum não é julgada: fica pendente no PR, com o aviso de P5.
  - Se o GitHub ou a validação não responderem nas três tentativas do job, a entrega fica `failed`, o PR fica `changes_requested` com a revisão pendente e a tarefa continua em `in_code_review`.
  - A aprovação do revisor só muda o PR com a tarefa em `in_code_review`. PR `merged` não muda mais. O merge de um PR que constava como fechado ainda conclui a tarefa.
  - O exemplo `quality_check → done` de "Transições inválidas" (spec 009 e RF-014) virou `spec_review → done`: a transição passou a existir para o webhook (P4).
  - O pedido de override de um feedback do revisor responde 409, como já era na 012 (o plano dizia 404).
  - A escalada por PR fechado não comenta no Jira: o motivo fica no evento (`pr_closed_unmerged`) e no próximo passo do status.
  - Cenários "Pedido do revisor muda o escopo", "Pedido do revisor contraria a base de conhecimento" e "Aprovar o CP2 com feedback não aplicado" (este também no aceite): os dois primeiros são conferidos nos testes do worker e da API, com o veredito programado; o aceite cobre o conflito com regra, com o juiz fake.
- 2026-12-18 — **Textos que só o agente lê, fora da tabela (confirmados por Luigi em 2026-12-20):** os rótulos do `get_pull_request_context` ("Contexto do PR de {key}", "Padrão de PR da empresa", "Convenção de PR do projeto", "Commit aprovado", "PR da tarefa: …" e a instrução de escrever título e resumo), o aviso do `start_implementation` com o pedido do revisor pendente, e "pedido do revisor {login} no PR" no `get_issue_context`.
- 2026-12-18 — **Limites conhecidos:**
  - PR draft não existe em todo plano do GitHub (repositório privado de organização no plano gratuito): a recusa vira "Não foi possível abrir o PR: o GitHub recusou a operação." (D7 mantém "sempre draft").
  - Depois do checkpoint 3 o servidor não confere commits novos na branch (P6 só cobre até o checkpoint 3).
  - O texto do revisor é gravado e julgado no servidor depois da varredura de segredos; pode trazer um trecho de código que ele colou no comentário. O diff nunca é lido.
  - O GitHub não reentrega sozinho uma entrega que recebeu 202: a que ficou `failed` só é retomada pela reentrega manual no painel do app.
  - O push usa o Git e a credencial do dev; fora do Claude Code (terminal, alias) o dev ainda consegue publicar outro commit, e a abertura do PR recusa porque o head não é o dos gates.
  - Tarefa com PR mergeado num estado sem saída para `done` (antes do checkpoint 2, por exemplo depois de `escalated → spec_generating`) fica onde está, com o PR `merged`.
- 2026-12-19 — **Quem leva a tarefa de volta a `implementing` é o dev, não o webhook** (achado do Luigi no roteiro manual, aprovado por ele no mesmo dia). Com a transição no webhook, o tempo até o dev perceber o pedido contava como implementação, e o Jira mostrava "em implementação" sem ninguém trabalhando. Passa a valer, no lugar do que P1, P2, P3 e D10 diziam sobre a ida a `implementing`:
  - O "Request changes" em `in_code_review` grava o feedback do revisor e põe o PR em `changes_requested`; a tarefa não se move, seja o feedback aceito, recusado por regra ou documento, ou de mudança de escopo.
  - `in_code_review → implementing` é do dev (ator `user`), feita pelo `/issue-pilot:dev` na rota de transições, e só com o PR em `changes_requested` ou com um pedido do revisor pendente de aplicação. Fora disso, 409 com "{key} está em revisão e o revisor não pediu mudanças. Aguarde a revisão do PR."
  - O feedback aceito do revisor fica pendente de aplicação em `in_code_review` e em `implementing`; o `save_spec` com o `feedbackId` continua só em `implementing`, sem transição.
  - Outro "Request changes" com um pedido do revisor ainda pendente de aplicação não vira feedback: fica como revisão pendente no PR, com o aviso de P5. Depois de um pedido recusado, o seguinte é julgado normalmente.
  - Revisão que ficou só pendente no PR (sem texto, ou validação fora do ar) também deixa o PR em `changes_requested`: o dev pode voltar a `implementing` e enviar o pedido como feedback no checkpoint 2.
  - O próximo passo de `in_code_review` com o PR em `changes_requested` passa a ser "O revisor pediu mudanças no PR {url}. Rode /issue-pilot:dev --id {key} para atendê-las ou responda ao revisor no PR."
  - O tempo em `in_code_review` passa a incluir a espera pelo dev; o que separa "esperando o revisor" de "esperando o dev" é o estado do PR e o evento `pull_request.review_submitted`.
  - **Textos novos, confirmados por Luigi em 2026-12-19:** as duas últimas linhas da tabela "Textos da interface".

- 2026-12-20 — **Correções da revisão independente:**
  - P7 também vale na abertura do PR: com um feedback liberado depois da aprovação do checkpoint 2 e ainda sem versão (a abertura anterior falhou e o dev enviou um feedback), `POST /issues/{issueKey}/pull-request` responde 409 com o mesmo texto de P7 ("Há um feedback aceito que ainda não foi aplicado. …"), antes de qualquer chamada ao GitHub. Sem isso, o PR era aberto e o feedback perdia a vez sem aviso. **Texto reaproveitado, confirmado por Luigi em 2026-12-20:** a frase termina em "antes de aprovar" e não segue o formato "Não foi possível abrir o PR: {motivo}."
  - O login do revisor só entra no evento se tiver o formato de um login do GitHub (letras, números, hífen, `_` e o sufixo `[bot]`, até 100 caracteres); revisão com outro login fica `ignored`.
  - Contrato: saiu do modelo de dados o `trigger` `review` do `issue.transitioned` (não existe desde 2026-12-19), e `getPullRequestContext` passou a dizer que a convenção de PR é a do perfil do projeto.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As sete abaixo foram levantadas em 2026-12-18, antes do plano, e **respondidas por Luigi no mesmo dia: aprovadas as sete recomendações**, que passam a valer como decisões registradas.

- [x] **P1 — Quem escreve o delta do revisor (contradiz a ADR-0015).** O cenário "Revisor pede mudanças" diz que, aceito o feedback, "a spec ganha uma nova versão com o delta e a tarefa vai para implementing", tudo a partir do webhook. Desde a 012 (ADR-0015, depois desta spec) o servidor nunca escreve spec: a versão nasce do `save_spec` do dev, e o `save_spec` só é aceito em `spec_generating` ou em `impl_review`. **Decisão:** o webhook grava o feedback `reviewer` aceito e leva a tarefa a `implementing`; o delta nasce no próximo `/issue-pilot:dev`, que aplica o feedback pendente (`save_spec` com o `feedbackId`, sem transição, tarefa em `implementing`) antes de implementar. Enquanto o feedback do revisor espera a versão, `implementing → quality_check` é recusado. O cenário passa a dizer isso.
- [x] **P2 — Pedido do revisor que muda o escopo.** O julgamento da 012 pode devolver mudança de escopo (altera um critério de aceite). Não existe `in_code_review → needs_info`, e `scope_changes.return_state` só aceita `spec_review` ou `impl_review`. **Decisão:** tratar como o pedido que fere regra: feedback gravado como `scope_change`, sem `ScopeChange` e sem delta; a tarefa vai a `implementing` e o `/issue-pilot:status` mostra um aviso próprio ("O pedido do revisor {login} muda os critérios de aceite {ACs}. Responda ao revisor no PR ou envie a mudança com /issue-pilot:feedback."). Se a mudança for desejada, o dev a envia no checkpoint 2, pelo fluxo normal do PO.
- [x] **P3 — Regra `warning` e trecho da base de conhecimento no pedido do revisor.** Na 012, regra `warning` exige `--justify` (o revisor não tem como justificar) e um trecho da base contrariado barra como `blocker` (P7 da 012); o texto desta spec só cita "a regra". O revisor também não pode pedir override (só o autor pede, e o autor é nulo). **Decisão:** `warning` não barra o pedido do revisor (aceito; as regras ficam no evento, e a validação da spec no `save_spec` continua valendo); trecho da base barra como regra `blocker`, com o texto "O pedido do revisor {login} conflita com o documento \"{título}\" (v{n}). Responda ao revisor no PR."; sem override para feedback do revisor.
- [x] **P4 — Merge ou fechamento do PR com a tarefa fora de `in_code_review`.** A máquina só tem as saídas de `in_code_review`. Depois de mudanças pedidas, a tarefa passa por `implementing`, `quality_check`, `impl_review` e `pr_draft` com o PR aberto: alguém pode mergear ou fechar o PR nesse meio (e fechar o draft em `pr_draft`). **Decisão:** (a) merge em qualquer estado com PR → `done` (o código já entrou; transições novas do ator `webhook`, com `reason: merged_outside_review` no evento), o que muda o glossário; (b) fechado sem merge fora de `in_code_review`: só `pull_requests.state = closed` e um aviso no status, a tarefa não se move; (c) em qualquer caso, a próxima aprovação do CP2 com o PR `closed` abre um PR novo, que substitui os dados na linha de `pull_requests` (uma linha por tarefa). PR reaberto no GitHub volta ao estado anterior da linha, sem mover a tarefa.
- [x] **P5 — "Request changes" com a tarefa fora de `in_code_review`** (segundo revisor depois de a tarefa já ter voltado a `implementing`, ou revisão num PR ainda draft). **Decisão:** não vira feedback nem move a tarefa; o PR fica `changes_requested`, o evento registra o revisor e o link, e o status ganha o aviso "Há uma revisão nova de {login} no PR: {url}." O dev decide se envia o pedido como feedback no checkpoint 2.
- [x] **P6 — Commits enviados depois dos gates.** O hook da 013 libera o push em `pr_draft` e `in_code_review`; a regra do modelo de dados só confere o commit na criação do PR. **Decisão:** a aprovação do CP3 também confere que o head da branch no GitHub é o commit aprovado pelos gates e recusa se não for ("O PR tem commits que não passaram pelos quality gates. Rode /issue-pilot:feedback ou desfaça os commits."); em `in_code_review` nada é conferido (limite conhecido).
- [x] **P7 — Aprovar o CP2 com feedback liberado e ainda não aplicado** (012: aceito no checkpoint 2, espera o `save_spec`). Aprovar faria o feedback perder a vez sem aviso. **Decisão:** recusar com 409 e o texto "Há um feedback aceito que ainda não foi aplicado. Rode /issue-pilot:feedback --id {key} --apply antes de aprovar."
