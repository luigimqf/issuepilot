# Feature 009 — Máquina de estados, eventos e sincronização com o issue tracker

- **Requisitos do PRD:** RF-014
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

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
- Site da entrega do Jira (pendência da 002, decidida em 2026-12-05): o `JiraWebhookHandler.verify` da 002 já exige `iss` e `context.cloudId` e devolve o `cloudId`; a 009 ignora (200, sem gravar) a entrega cujo `cloudId` difere do `external_account_id` da integração da rota — webhook órfão de um site anterior, que o desconectar não conseguiu apagar (contrato de `POST /webhooks/jira/{integrationId}`).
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
    Então recebo 409 com code "INVALID_TRANSITION" e a mensagem "Não é possível passar de <de> para <para>."

    Exemplos:
      | de              | para           |
      | ready           | implementing   |
      | needs_info      | spec_review    |
      | spec_review     | pr_draft       |
      | done            | implementing   |
      | quality_check   | done           |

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

  Cenário: Mudança manual de status no Jira
    Dado a tarefa em "implementing"
    Quando alguém muda o status direto no Jira
    Então o estado interno não muda
    E o worker reaplica o status mapeado de "implementing"
```

## Interface

- **Telas/mockups:** nenhuma
- **Endpoints (do contrato):** `POST /issues/{issueKey}/transitions`, `POST /issues/{issueKey}/comments`, `POST /webhooks/jira/{integrationId}`, `POST /webhooks/github`
- **Entidades afetadas:** `Issue`, `DomainEvent`, `StatusMapping` (leitura), `WebhookDelivery`

## Textos da interface

| Onde | Texto |
|---|---|
| Transição inválida | Não é possível passar de {de} para {para}. |
| Sincronização pendente (status no CLI) | O status no Jira ainda está sendo atualizado. |
| Sincronização falhou (saúde) | Mapeamento de status desatualizado: o status "{status}" não existe mais no Jira. |

## Decisões registradas

- Q2: novas transições `spec_review → needs_info` e `impl_review → needs_info` (mudança de escopo, feature 012).
- Q3: `escalated → spec_generating` via `/issue-pilot:spec`.
- PR fechado sem merge: `in_code_review → escalated` (feature 014).
- Timeout: `spec_generating` sem `save_spec` por 2 h volta a `previous_state` (job do worker a cada 10 min).
- Mudança manual de status no Jira: o worker reaplica o status mapeado.
- Retry: 8 tentativas, espera exponencial até 1 h.
- Deixado pronto pela 008 (2026-12-08): as checagens de saúde são uma função pura do domínio (`evaluateConfigHealth` em `packages/domain/src/config-health/`), alimentada por `loadHealthSnapshot` (`apps/api/src/modules/config-health/snapshot.ts`). O item `integrations.status_mapping` hoje só olha os estados sem status mapeado ("O mapeamento de status não cobre todos os estados da pipeline: {estados}."); o texto "Mapeamento de status desatualizado…" desta spec **não foi implementado** e entra aqui: checagem nova (ou estado novo da mesma) no catálogo do domínio, a ordem em `HEALTH_CHECK_ORDER` de `packages/contracts` (um teste de paridade quebra se divergirem) e o dado no snapshot. No `POST /webhooks/github`, o push que muda o `CLAUDE.md` já revalida o arquivo e enfileira `claude_md.consistency.check` depois do commit (ADR-0011); quem estender o endpoint mantém essa ordem.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
