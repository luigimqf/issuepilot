# ADR-0004 — Sintaxe dos comandos do plugin

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

No Claude Code, comandos de plugin são namespaced (`/issue-pilot:doc`). O documento de visão usava a forma com espaço (`/issue-pilot list`) até essa decisão.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A — Namespaced: `/issue-pilot:<comando>` | Segue a convenção nativa de plugins; cada comando é um arquivo em `plugin/commands/` | Mais caracteres para digitar |
| B — Um comando com subcomandos: `/issue-pilot <sub>` | Um só ponto de entrada | Foge da convenção; parsing próprio de argumentos |

## Decisão

Escolhemos **A**. Todos os comandos usam a forma `/issue-pilot:<comando>`: `login`, `doc`, `list`, `show`, `spec`, `feedback`, `approve`, `dev`, `pr`, `status`. Um arquivo por comando em `plugin/commands/`.

## Consequências

- **Positivas:** convenção nativa; documentação e autocomplete do Claude Code.
- **Negativas / riscos aceitos:** nenhum relevante.
- **O que precisaria acontecer para revermos:** mudança na convenção de plugins do Claude Code.
