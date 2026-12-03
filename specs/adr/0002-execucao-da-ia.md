# ADR-0002 — Onde roda a IA

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

A geração de spec e de código precisa do repositório do cliente. Enviar código-fonte ao backend aumenta o risco de segurança e de compliance para os clientes, e exige sandboxes na nuvem.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A — Só no Claude Code do dev | Código-fonte não sai da máquina do dev; reaproveita a licença e as ferramentas do Claude Code; sem infra de sandbox | Depende do ambiente do dev; validações locais podem ser contornadas |
| B — Também server-side (agentes em sandbox) | Execução padronizada e auditável | Código vai para a nuvem; custo e complexidade altos para o MVP |

## Decisão

Escolhemos **A** para o MVP: spec e código são gerados no Claude Code do dev, contra o repositório local. O backend fornece contexto (tarefa, RAG, regras, perfil) pelo MCP server e guarda os resultados (versões de spec, resultados de gates, eventos).

## Consequências

- **Positivas:** o código-fonte não precisa ser enviado ao backend.
- **Negativas / riscos aceitos:** gates rodam na máquina do dev; o backend confia no resultado registrado. A validação de conflito e a sugestão de regras **não** rodam no dev: ficam no servidor (ADR-0007), para que o próprio dev não possa contorná-las.
- **O que precisaria acontecer para revermos:** demanda enterprise por execução centralizada, ou necessidade de garantir gates à prova de adulteração.
