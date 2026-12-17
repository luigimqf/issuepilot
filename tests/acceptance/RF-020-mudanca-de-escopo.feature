# language: pt
# Fonte: specs/product.md (RF-020) e specs/features/012-feedback-conflito/spec.md.
# Mesma preparação de RF-018. O feedback "não precisa mandar e-mail de confirmação" altera o AC-2 ("o usuário
# recebe e-mail de confirmação"), e o juiz (fake) o marca como mudança de escopo. O PO decide na tela
# "Aprovações pendentes" do console, ou resolve editando a tarefa no Jira (fake + webhook de edição).
# Ajustes de forma, sem mudar o sentido: o Contexto traz o projeto, o template e o login; "uma mudança de
# escopo pendente" é a do cenário "Mudança de escopo volta ao PO", que parte da v1: a versão que aplica o
# feedback aprovado é a v2 (a spec 012 escreve "v3", contando uma versão a mais no histórico).
# A recusa no checkpoint 2 parte da preparação de RF-021 (v1 implementada e gates aprovados), com o mesmo AC-2.

Funcionalidade: Feedback que muda escopo volta ao PO
  Como PO
  Quero decidir mudanças de critério de aceite ou de regra de negócio
  Para que o dev não decida o escopo sozinho

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: Mudança de escopo volta ao PO
    Dado "PAG-42" em "spec_review" com AC-2 "o usuário recebe e-mail de confirmação"
    Quando envio o feedback "não precisa mandar e-mail de confirmação"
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
    Dado uma mudança de escopo pendente em "PAG-42"
    Quando o PO a recusa com a nota "o e-mail é exigência legal"
    Então "PAG-42" volta a "spec_review", o feedback não é aplicado e a nota aparece no /issue-pilot:status

  Cenário: PO recusa a mudança de escopo do checkpoint 2
    Dado "PAG-42" em "impl_review" com todos os gates aprovados
    E uma mudança de escopo pendente em "PAG-42"
    Quando o PO a recusa com a nota "o e-mail é exigência legal"
    Então "PAG-42" volta a "impl_review", o feedback não é aplicado e a nota aparece no /issue-pilot:status

  Cenário: PO resolve editando a tarefa
    Dado uma mudança de escopo pendente em "PAG-42"
    Quando o PO remove o AC-2 direto no Jira e a DoR passa
    Então a mudança fica "resolved_in_tracker" e "PAG-42" volta a "ready"

  Cenário: Tech Lead decide quando permitido
    Dado uma mudança de escopo pendente em "PAG-42"
    E o tenant com "PO ou Tech Lead" para mudanças de escopo
    Quando um Tech Lead aprova uma mudança de escopo
    Então a decisão vale como a do PO

  Cenário: Tech Lead sem permissão no padrão
    Dado uma mudança de escopo pendente em "PAG-42"
    E o tenant com "Só o PO"
    Quando um Tech Lead chama POST /scope-changes/{id}/decision
    Então recebe 403 com code "FORBIDDEN"
