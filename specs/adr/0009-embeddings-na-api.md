# ADR-0009 — Embeddings da consulta na API

- **Status:** aceita
- **Data:** 2026-12-07
- **Decisor:** Luigi

## Contexto

O ADR-0007 pôs a IA do servidor no worker, e a feature 005 transformou isso em regra de lint: `apps/api` não importa `@issue-pilot/ai`, só enfileira, e a chave da Claude API fica no worker. A busca da base de conhecimento (`POST /knowledge/search`, feature 006) é síncrona: precisa transformar a consulta em embedding dentro da requisição e tem meta de p95 abaixo de 800 ms. É a ferramenta `search_knowledge` do MCP, chamada várias vezes durante a escrita de uma spec.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A API gera o embedding da consulta (cliente da Voyage em `packages/ai`, usado por `@issue-pilot/knowledge`) | Uma chamada de rede a menos no caminho da busca; a busca não depende do worker estar no ar | `VOYAGE_API_KEY` passa a existir na API; a regra "IA só no worker" ganha uma exceção |
| A busca passa pelo worker (job com espera da resposta) | A regra da 005 fica intacta; nenhuma chave de IA na API | Latência da fila somada à da Voyage, com risco para o p95; a busca para se o worker parar; mais código para pedido e resposta |

## Decisão

Escolhemos a primeira opção. A API gera o embedding da consulta e executa a busca vetorial.

- O cliente da Voyage fica em `packages/ai`, exposto pelo subcaminho `@issue-pilot/ai/embeddings`, que só contém embeddings.
- `apps/api` continua sem importar `@issue-pilot/ai` nem `@issue-pilot/rules`. Ela importa `@issue-pilot/knowledge`, e `packages/knowledge` só pode importar o subcaminho de embeddings. As duas restrições são regras de lint.
- `VOYAGE_API_KEY` é lida pela API e pelo worker. `ANTHROPIC_API_KEY` continua só no worker: validação de conflito, sugestão de regras e achados de consistência não mudam.
- A consulta passa pela varredura de segredos antes de sair, e cada busca grava `ai_usage_records` (`operation = embedding`).
- Os embeddings dos documentos continuam sendo gerados no worker, na ingestão.

## Consequências

- **Positivas:** a busca responde com uma única chamada externa e não depende da fila; o modelo do servidor (Claude API) continua inalcançável pela API.
- **Negativas / riscos aceitos:** uma chave de fornecedor de IA a mais na API; com a Voyage fora, a busca responde 503 (pode ser repetida); cada busca tem custo de embedding, sem limite por tenant nesta feature.
- **O que precisaria acontecer para revermos:** custo de embeddings de consulta relevante no teto de APIs, exigência de manter toda chave de IA fora da API, ou troca para um modelo de embeddings hospedado por nós.
