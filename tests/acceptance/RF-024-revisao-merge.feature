# language: pt
# Fonte: specs/product.md (RF-024) e specs/features/014-pr-revisao/spec.md (com as decisões P1 a P7).
# Mesma preparação de RF-023. O revisor é alguém de fora do Issue-Pilot: a revisão é gravada no GitHub (fake) e
# entregue por webhook assinado; quem a lê e valida é o worker. Mudanças pedidas não movem a tarefa: quem a
# leva de volta a "implementing" é o dev, com o /issue-pilot:dev (2026-12-19). O julgamento do pedido do
# revisor usa o juiz fake do servidor, que reconhece "logar o CPF" contra a regra "Nunca registrar dados
# pessoais em logs" (o exemplo "logar o payload completo, com CPF" da spec usa essa frase aqui).
# Depois de mudanças pedidas, quem escreve o delta é o `spec-writer` (um modelo), simulado com o delta de
# fixture, e o `implementer` é um arquivo e um commit por tarefa do plano.

Funcionalidade: Checkpoint 3, revisão de terceiro e merge
  Como dev
  Quero marcar o PR como pronto para revisão e ver a tarefa concluída quando for mergeada
  Para fechar a pipeline sem sair do fluxo

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: CP3 — pronto para revisão
    Dado que "PAG-42" chegou a "pr_draft" pelo fluxo
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então o PR sai de draft
    E a tarefa vai para "in_code_review"
    E vejo "PR marcado como pronto para revisão."

  Cenário: Commits depois dos gates
    Dado que "PAG-42" chegou a "pr_draft" pelo fluxo
    E um commit novo enviado à branch depois dos gates
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a tarefa continua em "pr_draft"
    E vejo "O PR tem commits que não passaram pelos quality gates. Rode /issue-pilot:feedback ou desfaça os commits."

  Cenário: Revisor pede mudanças
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    Quando o revisor envia uma revisão "Request changes" no GitHub com 2 comentários
    Então os comentários viram um feedback de origem "reviewer", validado no servidor
    E a tarefa continua em "in_code_review" com o feedback pendente de aplicação
    E o evento registra o revisor e o link da revisão
    E o status mostra que o pedido do revisor ainda não virou versão da spec

  Cenário: Dev atende o pedido do revisor
    Dado "PAG-42" em "in_code_review" com o pedido do revisor ainda sem versão
    Quando o dev retoma a implementação com o delta do revisor
    Então a tarefa foi para "implementing" pelo dev, com um ciclo novo de gates
    E a nova versão da spec com o delta é salva antes de implementar

  Cenário: Dev sem pedido do revisor
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    Quando o dev tenta retomar a implementação
    Então a tarefa continua em "in_code_review"
    E vejo "PAG-42 está em revisão e o revisor não pediu mudanças. Aguarde a revisão do PR."

  Cenário: Segunda revisão antes de o dev agir
    Dado "PAG-42" em "in_code_review" com o pedido do revisor ainda sem versão
    Quando outro revisor envia "Request changes"
    Então nenhum feedback novo é criado e a tarefa continua em "in_code_review"
    E o status avisa da revisão nova

  Cenário: Gates sem o delta do revisor
    Dado "PAG-42" em "implementing" com o feedback do revisor ainda sem versão
    Quando a implementação tenta ir para os quality gates
    Então a tarefa continua em "implementing"
    E vejo o aviso de que o pedido do revisor ainda não virou versão da spec

  Cenário: Comentário do revisor fere regra
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    E a regra blocker "Nunca registrar dados pessoais em logs" na versão 3
    Quando o revisor pede para logar o CPF do cliente
    Então o feedback do revisor é recusado citando a regra
    E a tarefa continua em "in_code_review" sem delta
    E o status mostra o pedido do revisor em conflito com a regra

  Cenário: Reaproveitar o PR após mudanças
    Dado "PAG-42" com PR aberto, de volta em "impl_review" depois das correções
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a branch é enviada e o mesmo PR volta a draft com a descrição atualizada
    E a tarefa vai para "pr_draft"

  Cenário: PR fechado sem merge
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    Quando o PR é fechado sem merge
    Então a tarefa chega a "escalated" com o motivo "PR fechado sem merge"

  Cenário: Merge conclui a tarefa
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    Quando o PR é mergeado
    Então a tarefa chega a "done" e o Jira recebe o status mapeado de "done"

  Cenário: Merge fora de in_code_review
    Dado "PAG-42" em "implementing" com o feedback do revisor ainda sem versão
    Quando o PR é mergeado
    Então a tarefa chega a "done" e o Jira recebe o status mapeado de "done"

  Cenário: Aprovação do revisor
    Dado que "PAG-42" chegou a "in_code_review" pelo fluxo
    Quando o revisor aprova o PR
    Então o PR fica "approved" e a tarefa continua em "in_code_review"

  Cenário: Revisão fora de in_code_review
    Dado "PAG-42" em "implementing" com o feedback do revisor ainda sem versão
    Quando outro revisor envia "Request changes"
    Então nenhum feedback novo é criado e a tarefa continua em "implementing"
    E o status avisa da revisão nova
