# Feature 005 — Regras da empresa

- **Requisitos do PRD:** RF-009
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Permitir que Tech Lead e Admin cadastrem regras estruturadas (título, descrição, escopo, categoria, severidade), versionadas e imutáveis por versão, e aprovem ou recusem regras sugeridas pela IA. Expõe as regras efetivas para um repositório (MCP `get_rules`).

## Escopo

**Inclui**
- CRUD de regras com versionamento (`rules` + `rule_versions` somente inserção).
- Ciclo `suggested → active | rejected`, `active → archived`.
- Cálculo de regras efetivas para um repositório: tenant + projeto do repositório + repositório.
- Tela **Regras**: lista com filtros (severidade, categoria, status), formulário, histórico de versões, fila de sugeridas.
- Seed das regras de exemplo do documento de visão no ambiente local.
- Job de consistência regra × regra (Claude API) ao criar/editar regra; avisos na lista.

**Não inclui**
- Geração de regras sugeridas a partir de documentos (feature 006).
- Validação de conflito de feedback/spec (feature 012) e de conflito entre regras e `CLAUDE.md` (feature 008).

## Comportamento esperado

```gherkin
Funcionalidade: Regras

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
```

## Interface

- **Telas/mockups:** `design/telas/regras.html` (a criar)
- **Endpoints (do contrato):** `GET|POST /rules`, `GET|PATCH /rules/{ruleId}`, `POST /rules/{ruleId}/decision`, `GET /rules/{ruleId}/versions`
- **Entidades afetadas:** `Rule`, `RuleVersion`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Título | Regras |
| Botão principal | Nova regra |
| Ajuda severidade | Bloqueante impede spec, feedback e merge. Aviso exige justificativa. Informativa só orienta. |
| Rótulos de severidade | Bloqueante · Aviso · Informativa |
| Rótulos de categoria | Compliance · Segurança · Arquitetura · Código · Negócio |
| Sucesso | Regra criada. |
| Sem título | Informe o título da regra. |
| Escopo sem projeto | Escolha o projeto em que a regra vale. |
| Aba sugeridas | Sugeridas pela IA ({n}) |
| Botões sugerida | Aprovar · Recusar |
| Aviso de conflito | Possível conflito com a regra {título} (v{n}). |

## Decisões registradas

- Conflito regra × regra é detectado pela IA no servidor (worker, ADR-0007) quando uma regra ganha versão nova, gravado em `consistency_findings` e exibido como aviso na tela de Regras e na saúde da configuração.
- Mudar uma regra não afeta specs já aprovadas: a spec cita a versão usada.
- A geração de regras sugeridas fica na feature 006 (worker, após a indexação); esta feature cuida da fila de aprovação.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
