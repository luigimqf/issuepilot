# Feature 005 — Regras da empresa

- **Requisitos do PRD:** RF-009
- **Status:** concluída em 2026-12-07 (roteiro com a Claude API real conferido na T38)
- **Aprovada por / em:** Luigi, 2026-12-06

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

- **Telas/mockups:** `design/telas/regras.html` (aprovado em 2026-12-06)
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
- Respostas do Luigi em 2026-12-06 às perguntas levantadas antes do plano (Q1 a Q7):
  - Q1, mockup: `design/telas/regras.html` é criado na primeira tarefa da fase de frontend, a partir da tabela de textos, com selo "proposto" nos textos fora dela, e aprovado antes da tela.
  - Q2, origem da sugerida: a 005 cria `rules.source_document_version_id` sem FK. A FK e o nome do documento na fila chegam com a 006. Os testes inserem a regra sugerida por um repositório de `packages/db`, que a 006 reaproveita.
  - Q3, repositório desvinculado: as regras de escopo `repository` dele são arquivadas na mesma transação do desvínculo, com evento. Regra de projeto arquivado continua valendo para os repositórios dele e pode ser criada e editada (como perfis e templates na 004).
  - Q4, permissão e leitura: `rules.manage` no tenant inteiro gerencia tudo; restrito a um projeto, só as regras desse projeto e dos repositórios dele. Qualquer usuário do tenant lê as regras de tenant; quem enxerga o projeto lê as de projeto e de repositório. A tela Regras aparece no menu só para quem tem `rules.manage` em algum escopo; quem abrir o endereço sem a permissão vê as regras que pode ler, sem ações.
  - Q5, edição: o escopo não muda depois de criada a regra (400); `PATCH` só em regra `active` (409 nas demais); `PATCH` sem mudança não cria versão.
  - Q6, job de consistência: roda quando uma regra ativa ganha versão e também quando uma sugerida é aprovada. Compara só com regras ativas que podem valer juntas para um mesmo repositório.
  - Q7, seed: a 005 entrega um comando que grava as três regras de exemplo num tenant existente (`--tenant <slug>`); o seed local completo (tenants, usuários, projeto) não entra nesta feature.

- Decisões da execução (2026-12-06), registradas no `tasks.md`:
  - Os textos fora da tabela acima (rótulos, confirmações, avisos de sucesso, estados vazios) foram aprovados com o mockup e vivem em `design/telas/regras.html`; os do formulário e dos erros da API, em `RULE_MESSAGES` (`packages/contracts`).
  - Filtro de status da aba Regras: Ativas (padrão), Arquivadas, Recusadas e Todos. "Todos" traz todos os status, inclusive as sugeridas (com o selo "Sugerida" e sem ações; aprovar e recusar ficam na aba Sugeridas pela IA).
  - Descrição vazia: "Descreva a regra." (texto novo, aprovado pelo Luigi em 2026-12-06).
  - Textos acrescentados na revisão independente, aprovados pelo Luigi em 2026-12-07 (no mockup e em `RULE_MESSAGES`): "Escolha o repositório em que a regra vale.", "O título precisa ter ao menos 3 caracteres.", os 409 "Só regras ativas podem ser editadas.", "Esta regra já foi decidida. Atualize a lista.", "Só regras sugeridas podem ser aprovadas.", "Só regras sugeridas podem ser recusadas." e "Só regras ativas podem ser arquivadas.", além de "Usuário removido", "Carregando…", o aviso de acesso restrito no plural e o nome do escopo no diálogo de edição.
  - Respostas do Luigi em 2026-12-07 às ressalvas da segunda revisão independente:
    - Desvínculo de repositório: além de arquivar as regras ativas de escopo `repository` dele, recusa as sugeridas desse escopo na mesma transação (evento `rule.rejected` com `reason: repository_unlinked`). Elas aparecem em Recusadas com "Repositório desvinculado", sem texto novo. Criar ou aprovar regra do repositório espera o desvínculo em andamento terminar (trava na linha do repositório).
    - Textos de 400 da API aprovados como estão (em `RULE_MESSAGES`): "Regra de escopo tenant não leva projeto nem repositório." e "As regras efetivas de um repositório são sempre as ativas.".
    - "Sem ações" da sugerida no filtro Todos quer dizer sem Editar, Arquivar, Aprovar e Recusar; o botão "Histórico" (só leitura) continua.
    - Filtro padrão (Ativas) sem resultado, num tenant que tem regras em outros status: "Nenhuma regra ativa." (texto novo, no mockup).
  - Regra nova só em projeto ativo (o seletor não lista arquivados); regra de projeto arquivado continua editável.
  - O aviso de conflito aparece ao recarregar a lista (a checagem roda no worker depois do commit).

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
