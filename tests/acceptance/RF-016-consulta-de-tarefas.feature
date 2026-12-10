# language: pt
# Fonte: specs/product.md (RF-016) e specs/features/010-listagem-dor/spec.md.
# Os comandos falam com o MCP server real por stdio: list → list_issues; show → get_issue; status →
# get_issue_status. O dev é Ana (ana@acme.com), Developer no tenant inteiro, já logada no CLI (o Contexto
# diz). As tarefas do "list" nascem no Jira (fake) e entram pelo webhook de criação, que vincula a conta de
# Ana pelo e-mail; o "list" refaz a importação sob demanda. As dos cenários de "show" e "status" são gravadas
# direto no banco, no estado pedido.
# "Filtro inválido" traz a lista completa dos estados (a spec abrevia com "...").
# "Status e próximo passo": o texto segue a tabela "Textos da interface" ("Revise", com maiúscula).
# "Tarefa editada depois da spec" depende da tabela de specs (feature 011): fica pendente até lá.

Funcionalidade: Consulta de tarefas no CLI
  Como dev
  Quero ver as tarefas atribuídas a mim, com tipo, prioridade e estado, e o detalhe de cada uma
  Para saber o que fazer em seguida

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI

  Cenário: Listar minhas tarefas com filtros
    Dado bugs e features atribuídos a mim em vários estados
    Quando rodo "/issue-pilot:list --status ready --type bug"
    Então vejo só os bugs em "ready" atribuídos a mim, com chave, título, tipo, prioridade e estado

  Cenário: Lista vazia
    Quando rodo "/issue-pilot:list" sem tarefas atribuídas
    Então vejo "Nenhuma tarefa atribuída a você nos projetos a que você tem acesso."

  Cenário: Filtro inválido
    Quando rodo "/issue-pilot:list --status pronto"
    Então vejo "Estado inválido: pronto. Use um destes: needs_info, ready, spec_generating, spec_review, spec_approved, implementing, quality_check, impl_review, pr_draft, in_code_review, done, escalated."

  Cenário: Ver tarefa
    Dado "PAG-42" em "spec_review"
    Quando rodo "/issue-pilot:show --id PAG-42"
    Então vejo a tarefa, a spec atual (se houver), o histórico de feedback e o estado

  Cenário: Status e próximo passo
    Dado "PAG-42" em "spec_review"
    Quando rodo "/issue-pilot:status --id PAG-42"
    Então vejo "Estado: spec_review (checkpoint 1). Próximo passo: Revise a spec e rode /issue-pilot:approve --id PAG-42 ou /issue-pilot:feedback --id PAG-42 \"...\"."

  @depende-011 @fixme
  Cenário: Tarefa editada depois da spec
    Dado "PAG-42" em "spec_review" com a v1
    Quando o PO edita a descrição no Jira
    Então o estado não muda
    E o "/issue-pilot:status --id PAG-42" mostra "A tarefa foi alterada no Jira depois da spec v1. Considere regenerar com /issue-pilot:spec."

  Cenário: Tarefa sem acesso
    Quando rodo "/issue-pilot:show --id FIN-7" de um projeto a que não tenho acesso
    Então vejo "Tarefa não encontrada."
