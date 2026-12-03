# ADR-0007 — IA no servidor: validação de conflito, sugestão de regras e embeddings

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

O ADR-0002 coloca a geração de spec e código no Claude Code do dev. Mas o princípio 3 ("regras da empresa acima de pedidos individuais") exige que a validação de conflito não possa ser contornada pelo próprio dev. A base de conhecimento precisa de embeddings, e o documento de visão prevê regras sugeridas pela IA a partir de documentos enviados no console.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| Validação no servidor (Claude API) | À prova de adulteração; auditável; um só veredito | Custo e latência de LLM no servidor |
| Validação local (`rule-guardian`), servidor só registra | Sem custo no servidor | O dev pode contornar |
| Híbrido determinístico + local | Barato | Menos preciso; ainda contornável |

Embeddings: Voyage AI (recomendado pela Anthropic para RAG), OpenAI e self-hosted (bge-m3).

## Decisão

- **Validação de conflito** (`POST /rule-conflict-checks`, usada por `submitFeedback` e `saveSpecVersion`) roda no servidor com a **Claude API**. Ela compara o texto com as regras efetivas, com trechos da base de conhecimento e com os ACs, e detecta mudança de escopo. O `rule-guardian` do plugin só chama a ferramenta e explica o resultado ao dev; o veredito do servidor é final.
- **Sugestão de regras** roda no `worker` com a Claude API depois que um documento é indexado; as regras entram como `suggested`.
- **Achados de consistência** (regra × regra, `CLAUDE.md` × regra) são calculados no worker quando uma regra ou o `CLAUDE.md` muda, e guardados em `consistency_findings` (avisos na saúde da configuração).
- **Embeddings:** Voyage AI `voyage-3.5`, 1024 dimensões.
- Clientes atrás de interfaces em `packages/ai` (modelo configurável por env, prompts versionados no repositório). Toda chamada grava `ai_usage_records` (tenant, tarefa, operação, modelo, tokens).
- **Custo (D9):** a IA do servidor fica inclusa no preço da plataforma; spec e código usam a licença de Claude Code de cada dev.
- Antes de qualquer chamada: varredura de segredos e conteúdo do tenant delimitado como dado.

## Consequências

- **Positivas:** regras impossíveis de contornar pelo cliente; auditoria com o veredito e a regra citada; custo de IA medido por tarefa.
- **Negativas / riscos aceitos:** dependência da Claude API para aceitar feedback e salvar spec (se ela estiver fora, essas ações falham e podem ser repetidas); custo variável por uso, dentro do teto de US$ 150/mês de APIs; trechos do tenant saem da AWS para os provedores de IA.
- **O que precisaria acontecer para revermos:** custo de IA acima do teto, exigência de cliente para não enviar dados a terceiros (aí: modelo self-hosted), ou execução server-side dos agentes.
