# Feature 012 — Feedback, validação de conflito, override e mudança de escopo

- **Requisitos do PRD:** RF-018, RF-019, RF-020
- **Status:** concluída (roteiro manual feito em 2026-12-14); revista em 2026-12-17: a mudança de escopo recusada volta ao checkpoint (ver "Decisões registradas")
- **Aprovada por / em:** Luigi, 2026-12-14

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
    Então um comentário com o texto e o meu nome no corpo é criado no Jira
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
    Então o feedback fica com outcome "overridden"
    E a auditoria registra regra, versão, justificativa, quem pediu e quem aprovou
    E um comentário no Jira registra o override
    E o /issue-pilot:status mostra "Override aprovado por {nome}. Rode /issue-pilot:feedback --id PAG-42 --apply para aplicar o feedback."
    Quando rodo "/issue-pilot:feedback --id PAG-42 --apply"
    Então a nova versão da spec é criada a partir do feedback
    E vejo "Override aprovado por {nome}. O feedback foi aplicado na spec v2."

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
    Então "PAG-42" volta a "ready" e o próximo "/issue-pilot:spec" gera a v2 aplicando o feedback

  Cenário: PO recusa a mudança de escopo
    Quando o PO a recusa com a nota "o e-mail é exigência legal"
    Então "PAG-42" volta a "spec_review", o feedback não é aplicado e a nota aparece no /issue-pilot:status

  Cenário: PO recusa a mudança de escopo do checkpoint 2
    Dado "PAG-42" em "impl_review" com todos os gates aprovados
    E uma mudança de escopo pendente em "PAG-42"
    Quando o PO a recusa com a nota "o e-mail é exigência legal"
    Então "PAG-42" volta a "impl_review", o feedback não é aplicado e a nota aparece no /issue-pilot:status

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

- **Telas/mockups:** `design/telas/aprovacoes-pendentes.html` (aprovado por Luigi em 2026-12-14)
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
| Console — subtítulo (mockup, aprovado) | Pedidos que esperam a sua decisão. Cada decisão fica registrada na auditoria. |
| Console — apoio da aba Overrides (mockup, aprovado) | Feedbacks recusados por conflito que um dev pediu para seguir mesmo assim. Quem pediu não pode decidir o próprio pedido. |
| Console — apoio da aba Mudanças de escopo (mockup, aprovado) | Feedbacks que alteram critérios de aceite. A tarefa fica parada até você decidir aqui ou ajustar a tarefa no Jira. |
| Console — sem overrides (mockup, aprovado) | Nenhum override aguardando aprovação. / Os pedidos aparecem aqui quando um dev roda /issue-pilot:feedback --request-override. |
| Console — sem mudanças (mockup, aprovado) | Nenhuma mudança de escopo aguardando decisão. / Elas aparecem aqui quando um feedback altera um critério de aceite da tarefa. |
| Console — rótulos do item (mockup, aprovado) | Checkpoint {n} · Regra bloqueante · Documento · Feedback · Conflito · Justificativa · Critérios afetados: · O que muda · Pedido por {nome} em {data} às {hora}. · Recebida em {data} às {hora}. |
| Console — diálogos (mockup, aprovado) | Aprovar override? · Negar override? · Aprovar mudança de escopo? · Manter o escopo? · Nota (opcional) · A nota aparece para o dev no /issue-pilot:status. · Cancelar |
| Console — explicação: aprovar override (mockup, aprovado) | O feedback fica liberado, e o dev o aplica com /issue-pilot:feedback --apply. A decisão vira comentário na tarefa. |
| Console — explicação: negar override (mockup, aprovado) | O feedback continua recusado. Se este feedback tiver outros pedidos pendentes, eles também são negados. A decisão vira comentário na tarefa. |
| Console — explicação: aprovar mudança (mockup, aprovado) | A tarefa volta para a fila do dev, e a próxima spec aplica o feedback. |
| Console — explicação: manter escopo (mockup, aprovado) | A tarefa volta para a fila do dev, e o feedback não é aplicado. |
| Console — sucesso (mockup, aprovado) | Override aprovado. · Override negado. · Mudança de escopo aprovada. · Escopo mantido. |
| Console — falha ao carregar (revisão de 2026-12-15, aprovado) | Não foi possível carregar as aprovações pendentes. Recarregue a página. |
| Comentário Jira — override | Override pedido por {nome} para a regra "{regra}" (v{n}). Aguardando aprovação de um Tech Lead ou Admin. |
| Comentário Jira — escopo | O feedback "{texto}" muda o escopo ({ACs}): {explicação}. PO, valide no Issue-Pilot ou ajuste a tarefa. |
| Recusado por documento (P7) | Feedback recusado: conflita com o documento "{título} · versão {n}". {explicação} Você pode reformular ou pedir override. |
| Override fora do checkpoint (409; P9) | A tarefa não está mais no checkpoint deste feedback. |
| Override de feedback que perdeu a vez (409; revisão de 2026-12-15, aprovado) | Este feedback não pode mais ser aplicado: uma versão da spec foi salva depois dele. |
| Feedback novo com outro pendente de aplicação (409; P10; revisão de 2026-12-15, aprovado) | Há um feedback liberado e ainda não aplicado em {key}. Rode /issue-pilot:feedback --id {key} --apply antes de enviar outro. |
| Sem feedback a aplicar (`--apply`; plano, aprovado) | Não há feedback a aplicar em {key}. |
| Override já pedido (409; plano, aprovado) | Este feedback já tem um pedido de override. |
| Sem feedback recusado (`--request-override`; plano, aprovado) | Não há feedback recusado por conflito em {key} para pedir override. |
| Tarefa sem spec (409; plano, aprovado) | A tarefa {key} ainda não tem spec. Rode /issue-pilot:spec --id {key}. |
| Validação indisponível (503; execução, aprovado) | Não foi possível validar o feedback contra as regras agora. Tente de novo em instantes. |
| Feedback sem conflito (409; execução, aprovado) | Só um feedback recusado por conflito aceita pedido de override. |
| Feedback não aplicável (409 do `save_spec`; execução, aprovado) | Este feedback não pode ser aplicado: ele não está liberado, já virou versão ou a tarefa seguiu adiante. |
| Checagem — sem conflito (`check_rule_conflict` com feedback; execução, aprovado) | Nenhum conflito com as regras, a base de conhecimento e os critérios de aceite. |
| Checagem — regra de aviso (`check_rule_conflict` com feedback; execução, aprovado) | Este texto conflita com a regra de aviso "{regra}" (v{versão}): {explicação} |
| Checagem — mudança de escopo (`check_rule_conflict` com feedback; execução, aprovado) | Este texto muda o escopo ({ACs}): {explicação} |
| Pedido já decidido (409; plano, aprovado) | Este pedido já foi decidido. |
| Mudança já decidida (409; plano, aprovado) | Esta mudança de escopo já foi decidida. |
| Status — override pendente | Pedido de override aguardando aprovação de um Tech Lead ou Admin. |
| Status — override aprovado | Override aprovado por {nome}. Rode /issue-pilot:feedback --id {key} --apply para aplicar o feedback. |
| Status — feedback aceito sem versão (revisão de 2026-12-15, aprovado) | Feedback aceito e ainda não aplicado. Rode /issue-pilot:feedback --id {key} --apply para aplicar o feedback. |
| Status — nota de quem aprovou (linha seguinte, quando houver; revisão de 2026-12-15, aprovado) | Nota de {nome}: {nota} |
| Status — escopo pendente | Mudança de escopo aguardando a validação do PO. |
| Status — escopo aprovado | Mudança de escopo aprovada por {nome}. Rode /issue-pilot:spec --id {key} para aplicar o feedback. |
| Status — escopo recusado | Mudança de escopo recusada por {nome}: {nota} |
| Comentário Jira — feedback (P2) | Feedback de {nome} (checkpoint {n}): {texto} |
| Comentário Jira — justificativa (linha seguinte, quando houver) | Justificativa: {motivo} |
| Comentário Jira — override por documento | Override pedido por {nome} para o documento "{título} · versão {n}". Aguardando aprovação de um Tech Lead ou Admin. |
| Comentário Jira — override aprovado | Override aprovado por {nome} para a regra "{regra}" (v{n}). Justificativa: {justificativa} |
| Comentário Jira — override negado | Override negado por {nome} para a regra "{regra}" (v{n}). |
| `get_issue` — histórico | Feedback: {n} no histórico. |
| `get_issue` — linha do feedback (uma por feedback) | {data} [{resultado}] {texto} |

## Decisões registradas

- D6/Q2: mudança de escopo cria um `ScopeChange` e leva a tarefa a `needs_info`. Decide o PO; o Tech Lead também, se o tenant configurar `po_or_tech_lead`. Aprovada no console (ou resolvida editando a tarefa no Jira), a tarefa volta a `ready` e o próximo `/issue-pilot:spec` gera nova versão sobre a existente. Recusada, volta ao checkpoint de onde veio o feedback (revisto em 2026-12-17; ver abaixo).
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
- 2026-12-14 (Luigi, ao preparar o plano) — P1 a P9 respondidas com as recomendações do agente:
  - P1: o mockup `design/telas/aprovacoes-pendentes.html` é a primeira tarefa do frontend, com parada para aprovação; textos fora da tabela entram com selo "proposto".
  - P2: o comentário do Jira sai com a conta da integração (009); o corpo começa com "Feedback de {nome do dev} (checkpoint {n}):" e o autor fica em `feedbacks.author_user_id`. O cenário "autor = eu" confere o nome no corpo.
  - P3: a versão nova é sempre escrita pelo `spec-writer` na máquina do dev (ADR-0002) e salva por `save_spec`. Aprovar o override grava `overridden`, o evento e o comentário, e a tarefa fica onde está; o `/issue-pilot:status` avisa o dev, que aplica com `/issue-pilot:feedback --id <id> --apply` (flag nova). O contexto ganha `IssueContext.pendingFeedback`. "Override aprovado por {nome}. O feedback foi aplicado na spec v{n}." sai depois do `save_spec`.
  - P4: no CP2, `POST /feedback` grava `accepted` e o comentário sem transicionar; o `save_spec` com o `feedbackId` de um feedback do CP2 aceita `impl_review`, grava a versão e faz `impl_review → implementing` na mesma transação (a transição sai da rota genérica). `specs.approved_version` não muda. No CP1, `POST /feedback` faz `spec_review → spec_generating` e o `save_spec` volta a `spec_review`.
  - P5: com o `feedbackId` de um feedback `overridden`, o `save_spec` desconsidera os conflitos com as versões de regra que têm override aprovado para aquele feedback (versão exata) e registra `overriddenRuleVersionIds` em `spec.version_created`.
  - P6: `--request-override` cria um pedido por regra (ou documento) bloqueante do último feedback recusado, com a mesma justificativa; o feedback só fica `overridden` com todos aprovados; um negado mantém a recusa e fecha os outros pedidos pendentes do mesmo feedback como negados.
  - P7: `RuleConflict` ganha `source` (`rule` ou `document`) e a citação do documento; conflito com documento recusa como blocker e aceita override (`overrides.document_version_id`; exatamente um entre regra e documento). O veredito da spec no `save_spec` continua só contra regras (limite conhecido). O glossário passa a dizer que um trecho da base também pode barrar um feedback.
  - P8: a decisão da mudança de escopo no console é sempre gravada, mas a tarefa só vai a `ready` se `dor_result = passed`; senão fica em `needs_info` até a entrada (010) ver a DoR passar.
  - P9: aprovar um override com a tarefa fora do estado do checkpoint do feedback responde 409; negar continua possível.
- 2026-12-14 (Luigi) — plano aprovado, com as decisões de margem de plan › Riscos e decisões e os textos de apoio (acrescentados à tabela "Textos da interface"). Sem nota na decisão, os textos "Override negado por {nome}" e "Mudança de escopo recusada por {nome}" terminam no nome.
- O que mudou na execução (2026-12-14):
  - **Contrato:** além dos 17 itens do plano, entraram os schemas `ConflictDocument` (documento citado num conflito ou num pedido de override) e `PendingFeedback` (item de `IssueContext.pendingFeedback`).
  - **Julgamento:** o feedback tem motor e juiz próprios (`checkFeedbackConflict` em `packages/rules`, prompt `feedback-conflict/prompt.v1.ts`); o da spec não mudou. A busca na base é injetada pelo worker. Entram os 8 trechos mais próximos, cada um cortado em 4 000 caracteres. Fornecedor de embeddings fora → 503.
  - **Feedback que perde a vez:** um feedback liberado deixa de estar pendente de aplicação quando a tarefa sai do checkpoint dele ou quando uma versão da spec é salva depois dele sem aplicá-lo.
  - **Autor e pedido:** o feedback é sempre do dev (ator `user`), mesmo com o header de agente. Só o autor pede override do próprio feedback (para os outros, 404), e quem pediu não aprova nem nega.
  - **Comentários:** entram na fila dentro da transação que grava (feedback, pedido ou decisão); se a fila recusa, 503 e nada é gravado. A decisão da mudança de escopo não comenta no Jira.
  - **Avisos do status:** saem do feedback mais recente da tarefa. A nota de um override negado aparece enquanto a tarefa está no checkpoint; a de uma mudança recusada, enquanto ela está no checkpoint de onde veio o feedback, em `ready` ou em `needs_info` (o checkpoint entrou em 2026-12-17).
  - **CLI:** o `submit_feedback` aceito devolve uma instrução ao agente com o `feedbackId`; o texto para o dev ("Feedback aceito. Spec v{n} gerada…" ou "Override aprovado por {nome}…") sai do `save_spec`.
  - **Console:** o item do menu aparece para quem tem `overrides.approve` ou `scope_changes.approve` em algum projeto, com o selo da contagem; cada aba só existe para quem tem a permissão dela. No sucesso o diálogo fecha e o aviso sai pelo toast; o erro aparece dentro do diálogo.
  - **Banco:** a FK `spec_versions_feedback_fk` foi criada normal (não havia linha antiga a poupar); o enum `checkpoint` nasce na `0019_feedback`.
  - **Limites conhecidos:**
    - entre a decisão no console e o comando do dev, a spec ainda não reflete o feedback (o aviso no status cobre o intervalo);
    - o veredito da spec no `save_spec` continua só contra regras: um conflito com documento liberado por override não é conferido de novo ali;
    - o consumo do embedding da consulta é gravado sem a tarefa (`issue_id` nulo);
    - a mudança de escopo não guarda quem enviou o feedback no contrato (`ScopeChange` não tem o autor): a tela mostra só a data;
    - a tarefa em `needs_info` sem resultado de DoR gravado (anterior à 010) não volta a `ready` pela decisão no console, só pela edição no Jira;
    - o `spec-writer`, o `rule-guardian` e o comando `feedback.md` são arquivos de instrução: os testes conferem a estrutura deles e as ferramentas, não o texto que o modelo escreve. O comportamento real fica para o roteiro manual.

- Revisão independente (2026-12-15) — ressalvas corrigidas. Os quatro textos da revisão foram aprovados pelo Luigi em 2026-12-15.

- 2026-12-17 (Luigi) — achado do roteiro manual da 013: recusada a mudança de escopo de um feedback do checkpoint 2, a tarefa voltava a `ready`, e dali o único caminho era gerar uma versão sem mudança, aprovar o plano de novo e rodar os gates outra vez sobre o mesmo código. O `spec-writer` não tinha o que escrever e parava sem salvar, e a tarefa ficava presa em `spec_generating`. Decisão: **a recusa devolve a tarefa ao checkpoint de onde veio o feedback** (`scope_changes.return_state`: `spec_review` ou `impl_review`), com a spec e o código como estavam. Entram as transições `needs_info → spec_review` e `needs_info → impl_review`, do ator `scope_approver`. A aprovação continua indo para `ready`, e a condição da DoR (P8) vale para as duas: com a DoR falhando, a tarefa fica em `needs_info`. Os textos não mudam. A explicação do console ("A tarefa volta para a fila do dev, e o feedback não é aplicado.") continua certa. O exemplo `needs_info → spec_review` de "Transições inválidas" (spec 009) virou `needs_info → spec_approved`. Correção feita na branch da 013 (tarefas T66 a T72 de `013-implementacao-gates/tasks.md`).
  - **Cenário "PO aprova a mudança de escopo":** a versão que aplica o feedback é a v2 (a mudança parte da v1; o texto dizia "v3").
  - **Override de feedback que perdeu a vez:** pedir ou aprovar override de um feedback com uma versão da spec salva depois dele responde 409 (antes o override era aprovado e comentado no Jira, e o `--apply` não achava nada a aplicar). Negar continua possível.
  - **Avisos do status:** o feedback aceito que ainda não virou versão (agente interrompido) ganha aviso com o `--apply`; a nota de quem aprovou um override ou uma mudança de escopo aparece numa linha depois do aviso, enquanto o feedback espera a aplicação (o diálogo já dizia "A nota aparece para o dev no /issue-pilot:status.").
  - **Comentários:** o job que entra na fila dentro da transação leva `awaitsRequestEvent`; o worker só publica depois de achar o `issue.comment_requested`, tenta de novo enquanto não acha e, na última tentativa, desiste sem publicar (a API caiu antes do commit).
  - **Banco:** a reversão da `0019_feedback` limpa `spec_versions.created_from_feedback_id`, para a migração poder ser reaplicada.
  - **Mudança de escopo duplicada:** a violação de `scope_changes_pending_issue_key` vira 409 (não deveria acontecer: a tarefa com mudança pendente está em `needs_info`).
- 2026-12-15 (Luigi) — P10 respondida com a recomendação do agente: enquanto a tarefa tiver um feedback pendente de aplicação, o envio de um feedback novo responde 409, antes do julgamento (nenhuma chamada de IA, nada gravado, nenhum comentário). O dev aplica o pendente com o `--apply` e envia o outro depois. Assim dois feedbacks enviados em sequência não ficam liberados ao mesmo tempo, e nenhum perde a vez sem aviso. O texto do 409 foi aprovado pelo Luigi em 2026-12-15.
  - **Limite conhecido:** um override pedido antes e aprovado depois de outro feedback ser aceito no checkpoint 2 ainda deixa dois feedbacks liberados; salvar a versão de um faz o outro perder a vez.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.

(P1 a P9, levantadas em 2026-12-14, e P10, de 2026-12-15, estão em "Decisões registradas".)
