# Feature 009 — Máquina de estados, eventos e sincronização com o issue tracker

- **Requisitos do PRD:** RF-014
- **Status:** implementada em 2026-12-09; roteiro manual com o Jira e o GitHub reais feito em 2026-12-10 (T33, `roteiro-manual.md`)
- **Aprovada por / em:** Luigi, 2026-12-09

## Objetivo

Implementar em `packages/domain` a máquina com os 12 estados e transições do glossário, gravando um `DomainEvent` em cada transição, e sincronizar de forma assíncrona e idempotente o status, as labels e os comentários no Jira conforme o mapeamento do tenant. Receber webhooks e convertê-los em eventos de domínio.

## Escopo

**Inclui**
- Máquina de estados pura (sem I/O) com guardas por estado, ator e permissão; transições inválidas → `INVALID_TRANSITION`.
- Serviço de workflow: transiciona `issues.state` e grava `domain_events` na mesma transação; publica job de sincronização.
- Worker de sincronização: aplica `transition` e `setLabels` pelo mapeamento efetivo (projeto > tenant); retry exponencial; `external_sync_status`.
- Fila de comentários (`add_issue_comment`) com o mesmo mecanismo.
- Job de timeout de `spec_generating` (2 h).
- Endpoint de webhooks: verificação de assinatura, idempotência (`webhook_deliveries`), conversão via `WebhookHandler` em eventos de domínio e enfileiramento.
- Site da entrega do Jira (pendência da 002, decidida em 2026-12-05): o `JiraWebhookHandler.verify` da 002 já exige `iss` e `context.cloudId` e devolve o `cloudId`; a 009 ignora (200, sem gravar) a entrega sem integração ativa com esse `cloudId` e com algum dos `matchedWebhookIds` — webhook órfão de um site ou de uma conexão anterior, que o desconectar não conseguiu apagar (contrato de `POST /webhooks/jira`; URL única desde 2026-12-10, ADR-0012).
- Ferramentas MCP `transition_issue` e `add_issue_comment`.

**Não inclui**
- Lógica de cada checkpoint (features 010–014), que usa este serviço.
- Tratamento específico dos eventos de PR (feature 014) e de tarefa criada/editada (feature 010).

## Comportamento esperado

```gherkin
Funcionalidade: Máquina de estados e sincronização

  Cenário: Transição válida sincroniza com o Jira
    Dado a tarefa "PAG-42" em "spec_review"
    E o mapeamento "spec_approved" → status "Aprovado" + label "ip:spec-approved"
    Quando a tarefa transiciona para "spec_approved"
    Então "issues.state" é "spec_approved"
    E um evento "issue.transitioned" com from "spec_review" e to "spec_approved" é gravado na mesma transação
    E, em seguida, o Jira mostra o status "Aprovado" com a label "ip:spec-approved"

  Esquema do Cenário: Transições inválidas
    Dado a tarefa em "<de>"
    Quando alguém tenta levá-la para "<para>"
    Então recebo 409 com code "INVALID_TRANSITION" e a mensagem "<mensagem>"

    Exemplos:
      | de            | para          | mensagem                                                                            |
      | ready         | implementing  | A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor. |
      | needs_info    | spec_approved | Não é possível passar de needs_info para spec_approved.                             |
      | spec_review   | pr_draft      | Não é possível passar de spec_review para pr_draft.                                 |
      | done          | implementing  | A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor. |
      | spec_review   | done          | Não é possível passar de spec_review para done.                                     |

  Cenário: Estado sem status mapeado
    Dado "quality_check" mapeado só com a label "ip:quality-check"
    Quando a tarefa entra em "quality_check"
    Então só a label é aplicada no Jira e o status não muda

  Cenário: Labels de estados anteriores são removidas
    Dado a tarefa com a label "ip:spec-review"
    Quando ela vai para "spec_approved"
    Então a label "ip:spec-review" é removida e "ip:spec-approved" é aplicada

  Cenário: Jira indisponível
    Dado que o Jira responde 503
    Quando a tarefa transiciona
    Então o estado interno muda, "external_sync_status" fica "pending"
    E a sincronização é tentada de novo com espera crescente até ter sucesso

  Cenário: Falha permanente
    Dado que o Jira recusa a transição porque o status não existe mais
    Quando as tentativas se esgotam
    Então "external_sync_status" fica "failed"
    E a saúde da configuração mostra "Mapeamento de status desatualizado"

  Cenário: Webhook com assinatura inválida
    Quando recebo um webhook com assinatura errada
    Então respondo 401 e nada é processado

  Cenário: Webhook repetido
    Dado um webhook já processado com o mesmo id de entrega
    Quando ele chega de novo
    Então respondo 200 e não gero eventos duplicados

  Cenário: Timeout de spec_generating
    Dado "PAG-42" em "spec_generating" vindo de "ready" há mais de 2 h sem spec salva
    Quando o job de timeout roda
    Então "PAG-42" volta a "ready" com o evento "issue.transitioned" de ator "system" e motivo "timeout"

  Cenário: Transição de outro ator
    Dado a tarefa em "in_code_review"
    Quando um Developer tenta levá-la para "done"
    Então recebo 403 com code "FORBIDDEN" e o estado não muda

  Cenário: Webhook do Jira de outro site
    Dado uma entrega do Jira com assinatura válida e "cloudId" diferente do site da integração
    Quando ela chega
    Então respondo 200 e nada é gravado

  Cenário: GitHub App desinstalado
    Dado a integração do GitHub conectada
    Quando chega o webhook "installation" com a ação "deleted"
    Então a integração fica desconectada e um evento "integration.disconnected" de ator "webhook" é gravado

  Cenário: Mudança manual de status no Jira
    Dado a tarefa em "implementing"
    Quando alguém muda o status direto no Jira
    Então o estado interno não muda
    E o worker reaplica o status mapeado de "implementing"
```

## Interface

- **Telas/mockups:** nenhuma
- **Endpoints (do contrato):** `POST /issues/{issueKey}/transitions`, `POST /issues/{issueKey}/comments`, `POST /webhooks/jira`, `POST /webhooks/github`
- **Entidades afetadas:** `Issue`, `DomainEvent`, `StatusMapping` (leitura), `WebhookDelivery`

## Textos da interface

| Onde | Texto |
|---|---|
| Transição inválida | Não é possível passar de {de} para {para}. |
| Transição inválida para `implementing` (desde a feature 013, P9) | A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor. |
| Sincronização pendente (`/issue-pilot:status`, feature 010) | O status no Jira ainda está sendo atualizado. |
| Sincronização falhou (saúde) | Mapeamento de status desatualizado: o status "{status}" não existe mais no Jira. |
| Saúde, título do item (`integrations.status_sync`) | Status do Jira em dia |
| Sincronização falhou (saúde, próximo passo) | Atualize o mapeamento em Mapeamento de status. |
| Transição de outro ator (403) | Você não pode fazer esta transição. |
| Tarefa inexistente ou de projeto sem acesso (404) | Tarefa não encontrada. |
| Fila de comentários fora do ar (503) | Não foi possível enfileirar o comentário agora. Tente de novo em instantes. |
| CLI, `transition_issue` | Tarefa {chave} agora está em {estado}. |
| CLI, `add_issue_comment` | Comentário enviado para a tarefa {chave}. Ele aparece no Jira em instantes. |

## Decisões registradas

- Q2: novas transições `spec_review → needs_info` e `impl_review → needs_info` (mudança de escopo, feature 012).
- Q3: `escalated → spec_generating` via `/issue-pilot:spec`.
- PR fechado sem merge: `in_code_review → escalated` (feature 014).
- Timeout: `spec_generating` sem `save_spec` por 2 h volta a `previous_state` (job do worker a cada 10 min).
- Mudança manual de status no Jira: o worker reaplica o status mapeado.
- Retry: 8 tentativas, espera exponencial até 1 h.
- Deixado pronto pela 008 (2026-12-08): as checagens de saúde são uma função pura do domínio (`evaluateConfigHealth` em `packages/domain/src/config-health/`), alimentada por `loadHealthSnapshot` (`apps/api/src/modules/config-health/snapshot.ts`). O item `integrations.status_mapping` hoje só olha os estados sem status mapeado ("O mapeamento de status não cobre todos os estados da pipeline: {estados}."); o texto "Mapeamento de status desatualizado…" desta spec **não foi implementado** e entra aqui: checagem nova (ou estado novo da mesma) no catálogo do domínio, a ordem em `HEALTH_CHECK_ORDER` de `packages/contracts` (um teste de paridade quebra se divergirem) e o dado no snapshot. No `POST /webhooks/github`, o push que muda o `CLAUDE.md` já revalida o arquivo e enfileira `claude_md.consistency.check` depois do commit (ADR-0011); quem estender o endpoint mantém essa ordem.
- 2026-12-09 (Luigi, ao preparar o plano) — ferramentas MCP: `transition_issue` e `add_issue_comment` são implementadas aqui (as rotas da API são desta feature). As notas "Deixado pronto pela 007" das specs 011 e 012 e o `pending.ts` são corrigidos: a 011 e a 012 só usam as ferramentas.
- 2026-12-09 — `POST /issues/{issueKey}/transitions`: transição que não existe no glossário → 409 `INVALID_TRANSITION`; transição que existe mas não é do ator de quem chama → 403 `FORBIDDEN`. Na 009 a rota aceita todas as transições de Developer/Tech Lead (usuário com `pipeline.execute` no projeto, sem header de agente) e as de agente (header `X-Issue-Pilot-Agent` com o agente da transição: `spec-writer` em `spec_generating → spec_review`, `implementer` em `implementing → quality_check`). Transições de sistema e de webhook não passam pela rota. Cada feature seguinte fecha na rota genérica a transição que ganhar rota própria (011: aprovação e `save_spec`; 013: gates; 014: PR).
- 2026-12-09 — tabela `issues`: nasce aqui (migração com down, RLS, teste de isolamento), junto com a FK de `ai_usage_records.issue_id`. A importação continua na 010; os testes da 009 gravam as tarefas direto no banco.
- 2026-12-09 — timeout: o critério é só `state = spec_generating` há mais de 2 h (salvar a spec tira a tarefa desse estado; `specs` nasce na 011). Com `previous_state` nulo, a tarefa volta para `ready`.
- 2026-12-09 — webhook do GitHub: o push continua processado na API, antes da resposta (o fake de GitHub vive no processo da API; decisão da 003 mantida, e o contrato deixa de dizer que a 009 enfileira). `installation.deleted` desconecta a integração do GitHub do tenant (evento `integration.disconnected`, ator `webhook`). Toda entrega de instalação conhecida que não é tratada fica gravada como `ignored`; entrega de instalação sem integração ativa continua sem gravar nada. O job diário de retenção (30 dias) de `webhook_deliveries` entra aqui.
- 2026-12-09 — webhook do Jira: a 009 só reage à entrega de tarefa que já está em `issues` e cujo status ou labels divergem do mapeamento do estado atual; nesse caso o worker reaplica os dois. O resto fica gravado como `ignored` (criação e edição são da 010).
- 2026-12-09 — saúde: "Mapeamento de status desatualizado" é aviso (não bloqueia) e só aparece quando o status mapeado não existe mais no projeto do Jira (o worker confere a lista de status para separar esse caso de "o workflow não tem caminho"). As outras falhas permanentes (sem caminho no workflow, tarefa apagada, permissão perdida) só deixam `external_sync_status = failed` na 009, sem item na saúde. Salvar o mapeamento reenfileira as tarefas `failed` do escopo, e o item some quando a sincronização volta a `pending`.
- 2026-12-09 — o texto "O status no Jira ainda está sendo atualizado." fica para o `/issue-pilot:status` (010). A 009 só expõe `externalSyncStatus` na tarefa; `transition_issue` não mostra o texto.
- 2026-12-09 (Luigi, ao aprovar o plano) — a checagem da saúde tem chave própria, `integrations.status_sync`, logo depois de `integrations.status_mapping`, com o título "Status do Jira em dia"; com mais de um status apagado, a mensagem cita o primeiro na ordem da pipeline. Comentários não têm tabela própria: o texto vive no job até ser publicado (uma nova tentativa depois de resposta perdida do Jira pode duplicar o comentário; risco aceito). Credencial do Jira revogada ou integração desconectada: `failed` na hora, sem as 8 tentativas. Espera entre tentativas: 1, 2, 4, 8, 16, 32 e 60 min. `bullmq` entra como devDependency da raiz, só para o aceite do timeout. Sem ADR novo.
- O que mudou na execução (2026-12-09):
  - A sincronização registra o que aplicou no evento `issue.external_synced` (estado, id do status ou nulo, labels). É por ele que o aceite confere "o Jira mostra": o fake do Jira do worker vive em outro processo.
  - `issues` ganhou `external_sync_error` (código da última falha). A saúde só mostra `status_not_found`; os outros códigos ficam na tarefa.
  - Quando o estado muda enquanto o job fala com o Jira, o mesmo job reaplica com o estado novo (até 3 vezes) antes de marcar `synced`: o job da transição nova tem o mesmo id e não entra na fila enquanto o primeiro roda.
  - Uma varredura a cada 10 minutos (`issues.sync.sweep`) reenfileira as sincronizações `pending` paradas há mais de 15 minutos, para o caso de o Redis falhar logo depois do commit da transição.
  - No comentário, o job entra na fila antes do evento `issue.comment_requested`; se a fila recusar, a rota responde 503 e nada é gravado. O worker grava `issue.comment_posted` ou `issue.comment_failed`.
  - JSON malformado num webhook é recusado pelo parser da API com 400, antes da rota (não vira entrega `ignored`); o 400 entrou no contrato das duas rotas de webhook.
  - O header `X-Issue-Pilot-Agent` só vale com token de CLI (regra da 007): com a sessão do console, quem transiciona é sempre o usuário.
  - `toDomainEvents` do `WebhookHandler` ganhou o parâmetro opcional `eventType` (no GitHub o tipo do evento vem no header).
  - `SPEC_GENERATING_TIMEOUT_MINUTES` (já listada no `.env.example`) passou a ser lida pelo worker; `SYNC_MAX_ATTEMPTS` saiu do `.env.example` (as 8 tentativas são fixas, RF-014) e entrou `ISSUE_SYNC_BACKOFF_BASE_MS`.
  - Plugin 0.3.0. Textos novos fora da tabela original: os dois do CLI e os de 404 e 503 acima, aprovados por Luigi em 2026-12-09.
  - O fake do Jira ganhou o status "Aprovado" (id 10004), usado no primeiro cenário.
- 2026-12-10 (roteiro manual, T34 e T35): o Jira recusa o registro do webhook quando a mesma conta já tem um com outra URL. A recusa ganhou o código `webhook_url_conflict`, e a saúde ganhou o item `integrations.issue_tracker_webhook` ("Avisos do Jira"; textos na spec 008, aprovados em 2026-12-10), que avisa quando o Jira está conectado, há projeto com chave e não há webhook. O limite em si (uma URL por conta) foi resolvido no mesmo dia pela URL única (item seguinte).
- 2026-12-10 (Luigi; ADR-0012, T36): o webhook do Jira passa a ter **URL única do app**, `POST /webhooks/jira`; a rota com o id da integração deixa de existir. O tenant sai do site (`context.cloudId` do JWT) e dos ids em `matchedWebhookIds` do corpo, comparados com os webhooks registrados de cada integração do Jira não desconectada. Uma entrega que casa com webhooks de mais de um tenant é gravada e enfileirada em cada um. Sem `matchedWebhookIds` ou sem integração correspondente: 200, sem gravar. O cenário "Webhook do Jira de outro site" continua valendo (site sem integração). Sem produção ainda, não há migração dos webhooks já registrados: no ambiente local, o de `minha-empresa` foi refeito à mão.
- 2026-12-10 (roteiro manual, T37): o site do Jira pode ter dois status com o mesmo nome e ids diferentes (projetos gerenciados pela equipe têm status próprios), e mapear o status do outro projeto deixava a sincronização em `transition_unavailable`. A lista de status do site, usada no mapeamento padrão, mostra o projeto dono de cada status de projeto ("{status} (projeto {chave})"; texto e contrato na spec 002).
- 2026-12-10 (roteiro manual, T38): a entrega do Jira traz o retrato da tarefa na hora do evento, e a nossa própria transição gera uma entrega com as labels de antes. O worker não trata como mudança manual a entrega anterior à última sincronização concluída da tarefa (`last_synced_at`) nem a que chega com a sincronização pendente. O evento normalizado leva `occurredAt`. Limite aceito: a comparação depende dos relógios do Jira e do banco.
- 2026-12-10 (revisão independente; ressalvas corrigidas a pedido do Luigi, T39 a T43):
  - Entrega do Jira cujo processamento (`webhook.process`) falha nas 3 tentativas fica `failed` (código `internal`), em vez de presa em `received`. A divergência daquela entrega não é reaplicada (o Jira não reentrega o que recebeu 202): ela é corrigida na próxima entrega ou transição da tarefa.
  - Transição feita enquanto a sincronização da tarefa espera a próxima tentativa recomeça o job: ele roda na hora, com as 8 tentativas, em vez de herdar a espera e o contador da sincronização anterior. A varredura `issues.sync.sweep` não recomeça o job que espera (senão as tentativas nunca se esgotariam).
  - Se o estado muda enquanto o job falha na última tentativa, o estado novo não herda a falha: o job tenta de novo com o estado novo e, se falhar outra vez, deixa a tarefa `pending`; a varredura a reenfileira com as 8 tentativas.
  - O job do comentário espera 5 s antes da primeira tentativa. Se o enfileiramento passar do tempo limite (a API responde 503) e o job chegar ao Redis depois, a API o retira antes de ele rodar: o 503 continua querendo dizer que o comentário não será publicado. Limite: se a retirada não alcançar o job nesses 5 s (Redis muito lento), ele é publicado e o fato fica no log da API. No webhook do Jira, o job que chega depois do 503 roda e fecha a entrega normalmente.
  - Risco registrado (ADR-0012): o JWT da entrega do Jira não cobre o corpo nem o header `X-Atlassian-Webhook-Identifier` (não tem `qsh`) e vale 15 minutos. Quem capturar um JWT pode reenviá-lo com outro corpo nesse prazo, só para o mesmo site. O impacto é limitado: o worker relê o Jira antes de escrever, e o pior caso é uma sincronização a mais ou uma entrega gravada à toa. Barrar a reutilização do `jti` não foi implementado e fica como opção na ADR.
- 2026-12-10 (segunda revisão independente; ressalvas corrigidas a pedido do Luigi, T44 a T48):
  - Comentário: se o evento `issue.comment_requested` não puder ser gravado depois de o job entrar na fila, a API retira o job (que ainda espera os 5 s) e responde 500. Erro continua querendo dizer "o comentário não será publicado". Se a retirada falhar, o fato fica no log da API, sem o texto (o mesmo limite do 503).
  - Sincronização: quando o job `issue.sync` termina, o worker relê a tarefa e, se ela voltou a `pending` enquanto o job rodava, enfileira a sincronização de novo na hora. É o caso da transição gravada depois de o job marcar `synced`: o enfileiramento dela caía no job ainda ativo (mesmo id) e a tarefa esperava a varredura (15 a 25 minutos). O job que falha de vez não ganha esse reenfileiramento: a varredura continua cobrindo, com o intervalo dela.
  - `needs_info → ready` por PO ou Tech Lead (glossário: mudança de escopo decidida no console) não entra na 009: a máquina de estados só tem o ator `system` nessa transição, e a feature 012 acrescenta o ator quando implementar a decisão no console (nota na spec 012).
  - A resposta de `POST /issues/{issueKey}/transitions` traz o responsável (`assignee`, objeto `User` sem os papéis) quando a tarefa tem um; antes, o campo ficava de fora.
- 2026-12-17 (Luigi, achado do roteiro manual da 013): a mudança de escopo recusada devolve a tarefa ao checkpoint (`needs_info → spec_review` e `needs_info → impl_review`, ator `scope_approver`; ver a spec 012). O exemplo `needs_info → spec_review` de "Transições inválidas" passou a ser uma transição válida, de outro ator, e foi trocado por `needs_info → spec_approved`, com o mesmo sentido.

- 2026-12-18 — feature 014 (P4): o PR mergeado fora da revisão conclui a tarefa, e `quality_check → done` passou a existir (ator `webhook`). O exemplo de "Transições inválidas" virou `spec_review → done`; o dev que tenta `quality_check → done` pela rota recebe 403, como em toda transição de outro ator.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma. As oito dúvidas levantadas em 2026-12-09 foram respondidas no mesmo dia (ver "Decisões registradas", itens "2026-12-09").
