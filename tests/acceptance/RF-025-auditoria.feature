# language: pt
# Fonte: specs/product.md (RF-025) e specs/features/015-console-auditoria/spec.md.
# O histórico de "PAG-42" é feito pelo fluxo real das features 011 a 014 (CLI por stdio, com os agentes
# simulados): spec v1, feedback recusado pela regra blocker, override aprovado, spec v2, checkpoint 1, gates e PR.
# Ajustes de forma, sem mudar o sentido: os cenários sem ator dizem "que sou Auditor"; "o menu não aparece para
# mim" virou "o item não aparece no meu menu" (o passo antigo, de RF-003, confere a tela Início do Tech Lead);
# o cenário "Evento é imutável" do PRD é do banco (packages/db/tests/isolation.test.ts).

Funcionalidade: Auditoria
  Como Auditor
  Quero ver quem fez o quê, quando, em qual versão da spec e com qual regra citada
  Para conferir qualquer entrega sem alterar nada

  Cenário: Linha do tempo de uma tarefa
    Dado que sou Auditor
    E "PAG-42" passou por spec v1, feedback recusado, override aprovado, spec v2, aprovação do CP1, gates e PR
    Quando filtro a auditoria por "PAG-42"
    Então vejo os eventos em ordem cronológica com data/hora em America/Sao_Paulo, ator, tipo, versão da spec e regra citada

  Cenário: Filtrar por tipo e período
    Dado que sou Auditor
    E um override aprovado em "PAG-42"
    Quando filtro pelo tipo "override.decided" nos últimos 30 dias
    Então vejo só as decisões de override do período

  Cenário: Detalhe do evento
    Dado que sou Auditor
    E um feedback recusado pela regra blocker R (v3)
    Quando abro um evento "feedback.submitted" recusado
    Então vejo o texto do feedback, a regra com versão e a explicação do conflito

  Cenário: Ator agente
    Dado que sou Auditor
    E "PAG-42" passou por spec v1, feedback recusado, override aprovado, spec v2, aprovação do CP1, gates e PR
    Quando abro um evento gerado pelo agente "acceptance-verifier"
    Então o ator aparece como "Agente: acceptance-verifier" junto do dev que rodou o comando

  Cenário: Sem resultados
    Dado que sou Auditor
    Quando filtro por um período sem eventos
    Então vejo "Nenhum evento encontrado para os filtros escolhidos."

  Cenário: Escopo de projeto
    Dado um Tech Lead com papel só em "Pagamentos"
    Quando abre a auditoria
    Então vê apenas eventos de "Pagamentos" e eventos do tenant sem projeto que a permissão dele cobre

  Cenário: Somente leitura
    Dado que sou Auditor
    Quando abro a auditoria
    Então a tela não tem nenhuma ação de alteração

  Cenário: Sem permissão
    Dado o tenant "Acme" com um projeto "Pagamentos"
    E que sou Developer
    Quando chamo GET /audit-events
    Então recebo 403 com code "FORBIDDEN"
    E o item "Auditoria" não aparece no meu menu
