# language: pt
# Fonte: specs/product.md (RF-019) e specs/features/012-feedback-conflito/spec.md.
# Mesma preparação de RF-018. O feedback recusado é "logar o CPF do cliente para depurar", contra a regra
# blocker R = "Nunca registrar dados pessoais em logs" (versão 3). Quem decide o override usa a tela
# "Aprovações pendentes" do console; o dev aplica o feedback liberado com `--apply` (spec 012, P3): o
# `spec-writer` simulado salva uma versão que fere a mesma regra, e o servidor a aceita por causa do override.
# Ajustes de forma, sem mudar o sentido: "um Tech Lead aprova" virou "aprova o override" (o passo curto já
# existe em RF-009, para regra sugerida); o Contexto traz o projeto, o template e o login; cada cenário diz de
# onde parte.

Funcionalidade: Override de regra
  Como Tech Lead
  Quero aprovar exceções a regras de forma explícita e auditada
  Para que nenhuma regra seja contornada sem registro

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: Pedir override
    Dado um feedback recusado pela regra blocker R (v3)
    Quando rodo "/issue-pilot:feedback --id PAG-42 --request-override \"exigência do cliente, aprovada pelo jurídico\""
    Então o pedido fica "aguardando aprovação" e aparece em "Aprovações pendentes" para Tech Leads e Admins
    E um comentário no Jira avisa que há um override aguardando aprovação
    E vejo "Pedido de override enviado. Um Tech Lead ou Admin precisa aprovar."

  Cenário: Override aprovado
    Dado um pedido de override pendente
    Quando um Tech Lead aprova o override
    Então o feedback fica com outcome "overridden"
    E a auditoria registra regra, versão, justificativa, quem pediu e quem aprovou
    E um comentário no Jira registra o override
    E o /issue-pilot:status mostra o aviso do override aprovado
    Quando rodo "/issue-pilot:feedback --id PAG-42 --apply"
    Então a nova versão da spec é criada a partir do feedback
    E vejo o texto do override aplicado na spec v2

  Cenário: Override negado
    Dado um pedido de override pendente
    Quando um Tech Lead nega com a nota "use mascaramento"
    Então o feedback continua recusado e o dev vê a nota no /issue-pilot:status

  Cenário: Quem pediu não aprova
    Dado que sou Tech Lead e pedi o override
    Quando tento aprová-lo
    Então recebo 409 e vejo "Quem pediu o override não pode aprová-lo."

  Cenário: Developer não aprova override
    Dado um pedido de override pendente
    Quando um Developer chama POST /overrides/{id}/decision
    Então recebe 403 com code "FORBIDDEN"
