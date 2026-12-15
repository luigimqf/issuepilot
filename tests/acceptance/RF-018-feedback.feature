# language: pt
# Fonte: specs/product.md (RF-018) e specs/features/012-feedback-conflito/spec.md.
# Os comandos falam com o MCP server real por stdio. O `/issue-pilot:feedback` envia o texto com a ferramenta
# submit_feedback; quando o servidor aceita, quem escreve a versão nova é um modelo (o agente `spec-writer`,
# no Claude Code do dev): aqui ele é simulado com um delta de fixture (a última tarefa ativa invalidada e uma
# nova), salvo pela ferramenta real save_spec com o feedbackId. O Jira e a IA do servidor são os fakes do e2e;
# o worker julga o conflito e publica os comentários.
# O dev é Ana (ana@acme.com), Developer no tenant inteiro, logada no CLI num clone de acme/payments. A tarefa
# PAG-42 tem três critérios de aceite na descrição (o AC-2 é "o usuário recebe e-mail de confirmação"), e a v1
# da spec tem uma tarefa do plano por critério (T-1, T-2, T-3).
# Ajustes de forma, sem mudar o sentido: o Contexto traz o projeto, o template e o login; "envio" é o comando
# `/issue-pilot:feedback --id PAG-42 "<texto>"`; o autor do comentário vai no corpo (spec 012, P2).

Funcionalidade: Feedback com validação de conflito
  Como dev
  Quero dar feedback nos checkpoints e ter a spec atualizada só com o delta
  Para a IA não refazer tudo

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: Feedback aceito no CP1
    Dado "PAG-42" em "spec_review" com a v1 (T-1, T-2, T-3)
    Quando rodo "/issue-pilot:feedback --id PAG-42 \"usar fila em vez de cron para o reprocessamento\""
    Então um comentário com o texto e o meu nome no corpo é criado no Jira
    E a v2 é criada com T-3 "invalidated" e T-4 nova
    E a tarefa volta a "spec_review"
    E vejo "Feedback aceito. Spec v2 gerada: 1 tarefa nova, 1 invalidada."

  Cenário: Feedback em conflito com regra blocker
    Dado a regra blocker "Nunca registrar dados pessoais em logs" (versão 3)
    Quando envio o feedback "logar o CPF do cliente para depurar"
    Então vejo "Feedback recusado: conflita com a regra \"Nunca registrar dados pessoais em logs\" (v3)." seguido da explicação
    E nenhuma versão de spec é criada e a tarefa continua em "spec_review"
    E o evento "feedback.submitted" registra outcome "rejected_conflict" e a regra citada

  Cenário: Conflito com trecho da base de conhecimento
    Dado o trecho de "politica-lgpd.pdf" v2 que proíbe enviar CPF a terceiros
    Quando envio um feedback que manda o CPF para um serviço externo
    Então a recusa cita "politica-lgpd.pdf · versão 2"

  Cenário: Regra warning exige justificativa
    Dado a regra warning "Evitar dependências novas sem ADR"
    Quando envio o feedback "adicionar a lib X" sem justificativa
    Então vejo "Este feedback conflita com uma regra de aviso. Reenvie com --justify \"<motivo>\"."

  Cenário: Regra warning com justificativa
    Dado a regra warning "Evitar dependências novas sem ADR"
    Quando envio o feedback "adicionar a lib X" com --justify "a lib nativa não suporta streaming"
    Então o feedback é aceito e a justificativa aparece no comentário do Jira e na auditoria

  Cenário: Feedback fora de checkpoint
    Dado "PAG-42" em "implementing"
    Quando envio feedback
    Então vejo "Feedback só pode ser enviado nos estados spec_review ou impl_review."

  Cenário: Feedback vazio
    Dado "PAG-42" em "spec_review" com a v1 (T-1, T-2, T-3)
    Quando rodo "/issue-pilot:feedback --id PAG-42 \"\""
    Então vejo "Escreva o feedback entre aspas."
