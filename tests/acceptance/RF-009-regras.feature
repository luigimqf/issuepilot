# language: pt
# Fonte: specs/product.md (RF-009) e specs/features/005-regras/spec.md.
# Os cenários sem papel declarado rodam como Tech Lead (quem gerencia as regras no PRD).

Funcionalidade: Regras
  Como Tech Lead
  Quero cadastrar regras com escopo, categoria e severidade, e aprovar regras sugeridas pela IA
  Para que sejam aplicadas automaticamente em toda entrega

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Criar regra blocker
    Dado que sou Tech Lead
    Quando crio "Nunca registrar dados pessoais em logs", categoria "compliance", severidade "blocker", escopo "tenant"
    Então vejo "Regra criada."
    E a regra está ativa na versão 1
    E um evento "rule.version_created" é gravado

  Cenário: Campos obrigatórios
    Quando tento salvar uma regra sem título
    Então vejo "Informe o título da regra."

  Cenário: Escopo de projeto sem projeto
    Quando escolho o escopo "projeto" sem selecionar um projeto
    Então vejo "Escolha o projeto em que a regra vale."

  Cenário: Editar cria nova versão
    Dado a regra ativa na versão 1
    Quando altero a severidade para "warning"
    Então a regra passa para a versão 2
    E o histórico mostra as versões 1 e 2 com autor e data

  Cenário: Regras efetivas para um repositório
    Dado uma regra de tenant, uma do projeto "Pagamentos" e uma do repositório "acme/web"
    Quando consulto as regras efetivas de "acme/payments" (projeto "Pagamentos")
    Então recebo a regra de tenant e a do projeto, sem a de "acme/web"
    E regras arquivadas, recusadas ou sugeridas não aparecem

  Cenário: Aprovar regra sugerida
    Dado uma regra "sugerida" pela IA a partir de "politica-lgpd.pdf" v1
    Quando um Tech Lead aprova
    Então a regra fica ativa, com aprovador e documento de origem registrados

  Cenário: Recusar regra sugerida
    Quando um Admin recusa uma regra sugerida
    Então ela fica "recusada" e não vale em nenhuma spec

  Cenário: PO não gerencia regras
    Dado que sou PO
    Quando chamo POST /rules
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Regras em conflito
    Dado a regra "Logs devem incluir o CPF para rastreio" e a regra "Nunca registrar dados pessoais em logs"
    Quando a segunda é salva
    Então as duas aparecem com o aviso "Possível conflito com a regra {título} (v{n})." e a explicação

  Cenário: Arquivar regra
    Dado uma regra ativa
    Quando a arquivo
    Então ela some das regras efetivas e suas versões continuam consultáveis
