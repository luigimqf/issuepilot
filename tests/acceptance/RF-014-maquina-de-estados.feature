# language: pt
# Fonte: specs/product.md (RF-014) e specs/features/009-workflow-sync/spec.md.
# As tarefas são gravadas direto no banco (a importação do Jira é da feature 010). Quem transiciona é Ana,
# Developer no tenant inteiro, por `POST /issues/{issueKey}/transitions`; as transições de agente levam o
# header `X-Issue-Pilot-Agent`. Desde a feature 011, duas transições têm rota própria e é por ela que os
# cenários passam: aprovar o plano (`spec_review → spec_approved`, `POST /issues/{issueKey}/approvals`, com a
# spec gravada no banco) e salvar a spec (`spec_generating → spec_review`, `POST .../spec/versions`). O fake do Jira do worker vive em outro processo: "o Jira mostra" é conferido
# pelo evento `issue.external_synced`, que registra o status e as labels aplicados (o estado do fake é
# conferido nos testes do worker). O worker do e2e sobe sem os jobs agendados: o cenário do timeout
# enfileira o job para o tenant do cenário.

Funcionalidade: Máquina de estados e sincronização
  Como PO
  Quero que o status da tarefa no Jira reflita o estado real da pipeline
  Para não atualizar nada à mão

  Cenário: Transição válida sincroniza com o Jira
    Dado a tarefa "PAG-42" em "spec_review"
    E o mapeamento "spec_approved" → status "Aprovado" + label "ip:spec-approved"
    Quando a tarefa transiciona para "spec_approved"
    Então "issues.state" é "spec_approved"
    E um evento "issue.transitioned" com from "spec_review" e to "spec_approved" é gravado na mesma transação
    E em seguida, o Jira mostra o status "Aprovado" com a label "ip:spec-approved"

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

  Cenário: Transição de outro ator
    Dado a tarefa em "in_code_review"
    Quando um Developer tenta levá-la para "done"
    Então recebo 403 com code "FORBIDDEN" e o estado não muda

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

  Cenário: Webhook do Jira de outro site
    Dado uma entrega do Jira com assinatura válida e "cloudId" diferente do site da integração
    Quando ela chega
    Então respondo 200 e nada é gravado

  Cenário: GitHub App desinstalado
    Dado a integração do GitHub conectada
    Quando chega o webhook "installation" com a ação "deleted"
    Então a integração fica desconectada e um evento "integration.disconnected" de ator "webhook" é gravado

  Cenário: Timeout de spec_generating
    Dado "PAG-42" em "spec_generating" vindo de "ready" há mais de 2 h sem spec salva
    Quando o job de timeout roda
    Então "PAG-42" volta a "ready" com o evento "issue.transitioned" de ator "system" e motivo "timeout"

  Cenário: Mudança manual de status no Jira
    Dado a tarefa em "implementing"
    Quando alguém muda o status direto no Jira
    Então o estado interno não muda
    E o worker reaplica o status mapeado de "implementing"

  Cenário: Transição pela ferramenta do CLI
    Dado a tarefa "PAG-42" em "ready"
    Quando o dev usa a ferramenta "transition_issue" para levar "PAG-42" a "spec_generating"
    Então "issues.state" é "spec_generating"
