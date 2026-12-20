# language: pt
# Fonte: specs/product.md (RF-023) e specs/features/014-pr-revisao/spec.md.
# Os comandos falam com o MCP server real por stdio, num repositório Git temporário cujo `git push` vai para uma
# cópia `--bare` local (o "GitHub" do cenário). O GitHub é o fake, numa pasta que a API, o worker e o teste
# compartilham. Quem escreve o título e o resumo do PR é um modelo (o agente `pr-writer`): aqui ele é simulado
# com um título e um resumo de fixture, e as ferramentas reais são chamadas na ordem do comando
# (approve_checkpoint → get_pull_request_context → open_pull_request).
# O dev é Ana, Developer no tenant inteiro, logada no CLI num clone de acme/payments.

Funcionalidade: Checkpoint 2 e abertura do PR draft
  Como dev
  Quero aprovar a implementação e ter o PR aberto como draft
  Para conferir o PR antes de pedir a revisão

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto

  Cenário: Aprovar o CP2 abre o PR draft
    Dado "PAG-42" em "impl_review" com todos os gates bloqueantes aprovados
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a branch é enviada ao GitHub e um PR draft é aberto contra o branch padrão
    E o título segue o padrão de PR da empresa e cita "PAG-42"
    E a descrição tem resumo da spec, checklist dos ACs com evidência, resultado dos gates e link da tarefa
    E a tarefa vai para "pr_draft"
    E um comentário no Jira traz o link do PR
    E vejo o aviso do PR draft aberto

  Cenário: Falha ao abrir o PR
    Dado "PAG-42" em "impl_review" com todos os gates bloqueantes aprovados
    E que o GitHub recusa a criação do PR
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a tarefa continua em "impl_review"
    E vejo "Não foi possível abrir o PR: o GitHub recusou a operação. Tente de novo com /issue-pilot:pr --id PAG-42."

  Cenário: Nova tentativa com /pr
    Dado o CP2 aprovado e o PR ainda não aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então o PR draft é aberto
    E a tarefa vai para "pr_draft"

  Cenário: PR já aberto
    Dado "PAG-42" com PR aberto
    Quando rodo "/issue-pilot:pr --id PAG-42"
    Então vejo que a tarefa já tem um PR

  Cenário: Aprovar o CP2 com feedback não aplicado
    Dado "PAG-42" em "impl_review" com um feedback aceito ainda sem versão
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então a tarefa continua em "impl_review"
    E vejo "Há um feedback aceito que ainda não foi aplicado. Rode /issue-pilot:feedback --id PAG-42 --apply antes de aprovar."
