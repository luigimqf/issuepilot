# Feature 012 — Feedback, validação de conflito, override e mudança de escopo

- **Requisitos do PRD:** RF-018, RF-019, RF-020
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Com `/issue-pilot:feedback --id <id> "<texto>"` nos checkpoints 1 e 2, o feedback passa pela validação de conflito com as regras do tenant (estruturadas + base de conhecimento) e com os critérios de aceite. Sem conflito, vira comentário na tarefa e gera um delta na spec. Com conflito, é recusado citando a regra; o dev pode reformular ou pedir override, que só Tech Lead ou Tenant Admin aprovam. Feedback que muda escopo volta ao PO.

## Escopo

**Inclui**
- Comando `plugin/commands/feedback.md`.
- `POST /rule-conflict-checks` e `POST /issues/{key}/feedback` com os resultados `accepted`, `rejected_conflict`, `scope_change`; MCP `check_rule_conflict`.
- Feedback aceito no CP1: comentário no Jira (autor = dev), nova versão de spec com tarefas novas e/ou `invalidated`, `spec_review → spec_generating → spec_review`.
- Feedback aceito no CP2: delta na spec, `impl_review → implementing` (a execução do delta fica na feature 013).
- Severidade `warning`: aceito com justificativa obrigatória (Q5).
- Pedido de override (Q4) e decisão por quem tem `overrides.approve`, sempre diferente de quem pediu; registro na auditoria e comentário na tarefa.
- Tela **Aprovações pendentes** no console: overrides (Tech Lead/Admin) e mudanças de escopo (PO; Tech Lead se permitido), com badge de contagem no menu.
- Mudança de escopo: `ScopeChange` pendente, tarefa em `needs_info`, comentário ao PO; decisão no console ou resolução pela edição no Jira.

**Não inclui**
- Feedback do revisor terceiro via GitHub (D10; feature 014).

## Comportamento esperado

```gherkin
Funcionalidade: Feedback com validação de conflito

  Cenário: Feedback aceito no CP1
    Dado "PAG-42" em "spec_review" com a v1 (T-1, T-2, T-3)
    Quando rodo "/issue-pilot:feedback --id PAG-42 \"usar fila em vez de cron para o reprocessamento\""
    Então um comentário com o texto e autor = eu é criado no Jira
    E a v2 é criada com T-3 "invalidated" e T-4 nova
    E a tarefa volta a "spec_review"
    E vejo "Feedback aceito. Spec v2 gerada: 1 tarefa nova, 1 invalidada."

  Cenário: Feedback em conflito com regra blocker
    Dado a regra blocker "Nunca registrar dados pessoais em logs" (versão 3)
    Quando envio "logar o CPF do cliente para depurar"
    Então vejo "Feedback recusado: conflita com a regra \"Nunca registrar dados pessoais em logs\" (v3)." seguido da explicação
    E nenhuma versão de spec é criada e a tarefa continua em "spec_review"
    E o evento "feedback.submitted" registra outcome "rejected_conflict" e a regra citada

  Cenário: Conflito com trecho da base de conhecimento
    Dado o trecho de "politica-lgpd.pdf" v2 que proíbe enviar CPF a terceiros
    Quando envio um feedback que manda o CPF para um serviço externo
    Então a recusa cita "politica-lgpd.pdf · versão 2"

  Cenário: Regra warning exige justificativa
    Dado a regra warning "Evitar dependências novas sem ADR"
    Quando envio "adicionar a lib X" sem justificativa
    Então vejo "Este feedback conflita com uma regra de aviso. Reenvie com --justify \"<motivo>\"."

  Cenário: Regra warning com justificativa
    Quando envio "adicionar a lib X" com --justify "a lib nativa não suporta streaming"
    Então o feedback é aceito e a justificativa aparece no comentário do Jira e na auditoria

  Cenário: Pedir override
    Dado um feedback recusado pela regra blocker R (v3)
    Quando rodo "/issue-pilot:feedback --id PAG-42 --request-override \"exigência do cliente, aprovada pelo jurídico\""
    Então o pedido fica "aguardando aprovação" e aparece em "Aprovações pendentes" para Tech Leads e Admins
    E um comentário no Jira avisa que há um override aguardando aprovação
    E vejo "Pedido de override enviado. Um Tech Lead ou Admin precisa aprovar."

  Cenário: Override aprovado
    Dado um pedido de override pendente
    Quando um Tech Lead aprova
    Então o feedback é aplicado (nova versão de spec) com outcome "overridden"
    E a auditoria registra regra, versão, justificativa, quem pediu e quem aprovou
    E um comentário no Jira registra o override

  Cenário: Override negado
    Quando um Tech Lead nega com a nota "use mascaramento"
    Então o feedback continua recusado e o dev vê a nota no /issue-pilot:status

  Cenário: Quem pediu não aprova
    Dado que sou Tech Lead e pedi o override
    Quando tento aprová-lo
    Então recebo 409 e vejo "Quem pediu o override não pode aprová-lo."

  Cenário: Developer não aprova override
    Quando um Developer chama POST /overrides/{id}/decision
    Então recebe 403 com code "FORBIDDEN"

  Cenário: Mudança de escopo volta ao PO
    Dado "PAG-42" em "spec_review" com AC-2 "o usuário recebe e-mail de confirmação"
    Quando envio "não precisa mandar e-mail de confirmação"
    Então o feedback é marcado como mudança de escopo
    E a tarefa vai para "needs_info"
    E um comentário no Jira pede a validação do PO explicando a mudança no AC-2
    E a mudança aparece em "Aprovações pendentes"
    E vejo "Este feedback muda o escopo (AC-2). A tarefa voltou ao PO para validação."

  Cenário: PO aprova a mudança de escopo
    Dado uma mudança de escopo pendente em "PAG-42"
    Quando o PO a aprova em "Aprovações pendentes"
    Então "PAG-42" volta a "ready" e o próximo "/issue-pilot:spec" gera a v3 aplicando o feedback

  Cenário: PO recusa a mudança de escopo
    Quando o PO a recusa com a nota "o e-mail é exigência legal"
    Então "PAG-42" volta a "ready", o feedback não é aplicado e a nota aparece no /issue-pilot:status

  Cenário: PO resolve editando a tarefa
    Quando o PO remove o AC-2 direto no Jira e a DoR passa
    Então a mudança fica "resolved_in_tracker" e "PAG-42" volta a "ready"

  Cenário: Tech Lead decide quando permitido
    Dado o tenant com "PO ou Tech Lead" para mudanças de escopo
    Quando um Tech Lead aprova uma mudança de escopo
    Então a decisão vale como a do PO

  Cenário: Tech Lead sem permissão no padrão
    Dado o tenant com "Só o PO"
    Quando um Tech Lead chama POST /scope-changes/{id}/decision
    Então recebe 403 com code "FORBIDDEN"

  Cenário: Feedback fora de checkpoint
    Dado "PAG-42" em "implementing"
    Quando envio feedback
    Então vejo "Feedback só pode ser enviado nos estados spec_review ou impl_review."

  Cenário: Feedback vazio
    Quando rodo "/issue-pilot:feedback --id PAG-42 \"\""
    Então vejo "Escreva o feedback entre aspas."
```

## Interface

- **Telas/mockups:** `design/telas/aprovacoes-pendentes.html` (a criar)
- **Endpoints (do contrato):** `POST /rule-conflict-checks`, `GET|POST /issues/{issueKey}/feedback`, `POST /feedback/{feedbackId}/overrides`, `GET /overrides`, `POST /overrides/{overrideId}/decision`, `GET /scope-changes`, `POST /scope-changes/{scopeChangeId}/decision`, `POST /issues/{issueKey}/spec/versions`, `POST /issues/{issueKey}/comments`
- **Entidades afetadas:** `Feedback`, `Override`, `ScopeChange`, `AiUsageRecord`, `SpecVersion`, `PlanTask`, `Issue`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Aceito | Feedback aceito. Spec v{n} gerada: {novas} tarefa(s) nova(s), {invalidadas} invalidada(s). |
| Recusado | Feedback recusado: conflita com a regra "{regra}" (v{versão}). {explicação} Você pode reformular ou pedir override. |
| Warning sem justificativa | Este feedback conflita com uma regra de aviso. Reenvie com --justify "<motivo>". |
| Override pedido | Pedido de override enviado. Um Tech Lead ou Admin precisa aprovar. |
| Override aprovado | Override aprovado por {nome}. O feedback foi aplicado na spec v{n}. |
| Override negado | Override negado por {nome}: {nota} |
| Quem pediu aprova | Quem pediu o override não pode aprová-lo. |
| Mudança de escopo | Este feedback muda o escopo ({ACs}). A tarefa voltou ao PO para validação. |
| Fora de checkpoint | Feedback só pode ser enviado nos estados spec_review ou impl_review. |
| Vazio | Escreva o feedback entre aspas. |
| Console — título | Aprovações pendentes |
| Console — abas | Overrides ({n}) · Mudanças de escopo ({n}) |
| Console — botões override | Aprovar · Negar |
| Console — botões escopo | Aprovar mudança · Manter escopo |
| Comentário Jira — override | Override pedido por {nome} para a regra "{regra}" (v{n}). Aguardando aprovação de um Tech Lead ou Admin. |
| Comentário Jira — escopo | O feedback "{texto}" muda o escopo ({ACs}): {explicação}. PO, valide no Issue-Pilot ou ajuste a tarefa. |

## Decisões registradas

- D6/Q2: mudança de escopo cria um `ScopeChange` e leva a tarefa a `needs_info`. Decide o PO; o Tech Lead também, se o tenant configurar `po_or_tech_lead`. Aprovada ou recusada no console (ou resolvida editando a tarefa no Jira), a tarefa volta a `ready` e o próximo `/issue-pilot:spec` gera nova versão sobre a existente.
- Q4: `/issue-pilot:feedback --id <id> --request-override "<justificativa>"` pede override do último feedback recusado; decisão na tela **Aprovações pendentes** (overrides + mudanças de escopo).
- Q5: `--justify "<motivo>"` para regra warning; a justificativa vai ao comentário no Jira e à auditoria.
- Q6: validação de conflito no servidor com a Claude API (ADR-0007).
- Aviso aos aprovadores: comentário no Jira + badge em "Aprovações pendentes" no console; sem e-mail no MVP.
- Deixado pronto pela 005 (2026-12-06): `GET /rules?effectiveForRepositoryId=` e `rulesRepo.listEffectiveRules` devolvem as regras ativas que valem para um repositório (tenant, projeto e o próprio repositório), com a versão atual; `packages/ai` tem a interface de juiz com saída estruturada, o adapter da Claude API, o fake, `redactSecrets` e o consumo gravado em `ai_usage_records` (`aiUsageRepo`). Nada da validação de conflito do feedback foi implementado na 005.
- Deixado pronto pela 006 (2026-12-07): a busca na base de conhecimento (`searchKnowledge` de `@issue-pilot/knowledge`, usada pela API e disponível ao worker) devolve trechos com documento e versão, para o cenário "Conflito com trecho da base de conhecimento"; `Rule.sourceDocument` (`documentId`, `title`, `version`) diz de que documento veio uma regra sugerida pela IA. Arquivar o documento recusa as sugeridas pendentes dele; as aprovadas continuam valendo. Nada da validação de conflito do feedback foi implementado na 006.
- Deixado pronto pela 007 (2026-12-08): `check_rule_conflict` está registrada no MCP server e responde "ainda não está disponível" depois da verificação comum; a implementação entra aqui (a 011 também a usa). `add_issue_comment` é implementada na 009 (corrigido em 2026-12-09); esta feature só a usa. Erros da API chegam ao dev com a mensagem da própria API (`errorText` em `apps/mcp-server/src/messages.ts`), inclusive o 429 e o 503.
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. `add_issue_comment` e `POST /issues/{issueKey}/comments` funcionam: o comentário é publicado pelo worker com o token da integração (no Jira, o autor é a conta que conectou a integração, não o dev; o cenário "autor = eu" precisa decidir como mostrar o autor). Não há tabela de comentários: o texto vive no job, e uma nova tentativa depois de resposta perdida do Jira pode duplicar o comentário. As transições `spec_review → needs_info` e `impl_review → needs_info` são do ator `system` (não passam pela rota genérica). `needs_info → ready` também só tem o ator `system` na máquina de estados: o caminho do glossário por PO ou Tech Lead (mudança de escopo decidida no console, conforme `scopeChangeApprover`) entra aqui, com o ator novo em `TRANSITIONS` e a conferência do papel no service.
- Deixado pronto pela 010 (2026-12-10): as tarefas entram na pipeline pelo worker (`apps/worker/src/workflow/issue-intake.ts`, ADR-0013), em `ready` ou `needs_info`, com `issues.dor_result` e `dor_missing_fields`; a decisão é `planIntake` (`packages/domain/src/workflow/intake.ts`). `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status` e `POST /issues/{issueKey}/dor-validation` existem (`IssueQueryService`, módulo `workflow`), com as ferramentas `list_issues`, `get_issue` e `get_issue_status` (`apps/mcp-server/src/tools/issues.ts`) e os comandos `list`, `show` e `status`. A leitura não exige permissão: é limitada aos projetos em que o usuário tem papel. O próximo passo por estado é `issueNextStep` e a linha do status é `issueStatusLine`, em `packages/contracts/src/issues.ts`; **a preencher aqui:** `IssueDetail.feedback` (hoje sempre `[]`) e a linha "Feedback: nenhum." do `get_issue`. **Mudança de escopo × DoR:** a entrada só leva a tarefa de `needs_info` a `ready` quando a DoR passa e (a) o `dor_result` gravado não era `passed`, ou (b) o gatilho foi uma edição no Jira (webhook). Uma tarefa que esta feature manda a `needs_info` com a DoR já passando não volta a `ready` por um `/issue-pilot:list`; volta quando o PO edita a tarefa no Jira. Nesse caso a entrada grava `issue.transitioned` (`needs_info → ready`, ator `system`, `trigger: dor`) e `issue.dor_validated`: é o ponto para marcar a mudança de escopo como `resolved_in_tracker` (hoje a entrada não conhece `scope_changes`; a 012 acrescenta isso em `issue-intake.ts`, na mesma transação). O próximo passo de `needs_info` sem lista de campos é "Aguarde o PO completar a tarefa no Jira."; a nota da decisão recusada no `/issue-pilot:status` entra por `IssueStatus.notices`.
- Deixado pronto pela 011 (2026-12-11): `POST /rule-conflict-checks` e a ferramenta `check_rule_conflict` existem (a nota da 007 acima ficou superada). O julgamento roda no worker (ADR-0014): a API enfileira `rule_conflict.check` na fila `conflicts` e espera (`WorkflowQueue.runRuleConflictCheck`; sem resposta → 503); o motor é `checkRuleConflict` de `@issue-pilot/rules`, com o juiz `SpecConflictJudge` de `@issue-pilot/ai` (prompt `spec-conflict/prompt.v1.ts`, que já aceita `subject: feedback`), o consumo em `ai_usage_records` (`rule_conflict_check`, com a tarefa) e o cache do veredito por 30 minutos. **O que falta e entra aqui:** os trechos da base de conhecimento e os critérios de aceite no julgamento, a detecção de mudança de escopo (`scopeChange.detected` sai sempre `false`), e a citação de documento na recusa (`RuleConflict` só tem regra). `POST /issues/{issueKey}/spec/versions` (`SpecsService.save`) grava a versão e faz `spec_generating → spec_review`; já aceita `feedbackId`, gravado em `spec_versions.created_from_feedback_id` (**sem FK**: a 012 cria `feedbacks` e a FK). O plano é um delta (`add`, `invalidate`, `keep`), conferido por `validateSpecVersion` do domínio; `plan_tasks.code` nunca é reaproveitado. `specs.approved_version` só muda em `POST /issues/{issueKey}/approvals` (hoje só `checkpoint: plan`; o schema Zod `approvalInputSchema` precisa aceitar os outros na 013 e na 014). O agente `rule-guardian` (`plugin/agents/rule-guardian.md`) só chama `check_rule_conflict` e explica o veredito. A rota genérica de transições recusa `spec_generating → spec_review` e `spec_review → spec_approved` (403). O texto do 422 de spec é `SPEC_MESSAGES.ruleConflict`; o de feedback é desta feature.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
