# language: pt
# Fonte: specs/product.md (RF-021) e specs/features/013-implementacao-gates/spec.md.
# Os comandos falam com o MCP server real por stdio, num repositório Git temporário. Quem escreve o código é um
# modelo (o agente `implementer`, no Claude Code do dev): aqui ele é simulado com um arquivo e um commit por
# tarefa do plano, e as ferramentas reais são chamadas na ordem do comando (start_implementation →
# complete_plan_task → start_quality_gates → record_gate_result).
# O dev é Ana, Developer no tenant inteiro, logada no CLI num clone de acme/payments. A PAG-42 tem três
# critérios de aceite, e a v1 da spec tem uma tarefa do plano por critério (T-1, T-2, T-3).
# Ajustes de forma, sem mudar o sentido: o delta da fixture invalida a última tarefa ativa, então quem é
# revertida no cenário do delta é a T-3 (no PRD, T-2); a tarefa em "escalated" chega lá pelos gates.

Funcionalidade: Implementação incremental
  Como dev
  Quero que a IA implemente o plano tarefa por tarefa e, depois de feedback, só o delta
  Para não refazer o que já está pronto

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: Primeira implementação
    Dado "PAG-42" em "spec_approved" com T-1, T-2 e T-3 "pending"
    Quando rodo o dev da tarefa sem rodar os gates
    Então a branch "feat/PAG-42-reprocessamento" é criada
    E T-1, T-2 e T-3 são implementadas em ordem, cada uma marcada "done" com o commit
    E a tarefa vai para "quality_check"
    E vejo "Implementando 3 tarefa(s) do plano na branch feat/PAG-42-reprocessamento."

  Cenário: Implementar só o delta
    Dado a spec v2 com T-1 e T-2 "done", T-3 "invalidated" e T-4 "pending"
    Quando rodo o dev da tarefa sem rodar os gates
    Então a IA reverte T-3, implementa T-4 e não altera os arquivos de T-1
    E T-3 não volta a aparecer no delta

  Cenário: Feedback aceito no CP2 gera delta
    Dado "PAG-42" em "impl_review" com todos os gates aprovados
    Quando rodo "/issue-pilot:feedback --id PAG-42 \"usar fila em vez de cron para o reprocessamento\""
    Então a tarefa vai para "implementing"
    E o próximo dev executa só o delta

  Cenário: Retomar após escalada
    Dado "PAG-42" escalada pelos quality gates
    Quando rodo o dev da tarefa sem rodar os gates
    Então a tarefa passou a "implementing" com o contador de iterações zerado

  Cenário: Estado errado
    Dado "PAG-42" em "spec_review"
    Quando rodo o dev da tarefa sem rodar os gates
    Então vejo "A implementação só pode rodar nos estados spec_approved, implementing ou escalated, ou em in_code_review com mudanças pedidas pelo revisor."

  Cenário: Outro repositório do mesmo projeto
    Dado "PAG-42" em "spec_approved" com T-1, T-2 e T-3 "pending"
    E que abro o Claude Code no clone de "acme/checkout", do mesmo projeto
    Quando rodo o dev da tarefa sem rodar os gates
    Então vejo "A spec v1 de PAG-42 foi escrita para o repositório acme/payments. Rode /issue-pilot:dev nele."
    E a tarefa continua em "spec_approved"
