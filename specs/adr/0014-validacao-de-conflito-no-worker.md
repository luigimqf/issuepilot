# ADR-0014 — Validação de conflito e contexto da spec no worker; a API enfileira e espera

- **Status:** aceita
- **Data:** 2026-12-11
- **Decisor:** Luigi

## Contexto

A feature 011 precisa de duas respostas na mesma requisição do dev:

- o veredito da validação de conflito com as regras (ADR-0007), em `POST /rule-conflict-checks` e dentro de `POST /issues/{issueKey}/spec/versions` (422 `RULE_CONFLICT` na hora);
- o conteúdo atual da tarefa no issue tracker (descrição e comentários), em `GET /issues/{issueKey}/context`, porque a 010 não grava a descrição.

Restrições já decididas: a API não importa `packages/ai`, e a chave da Claude API existe só no worker (feature 005); a API não lê a tarefa no Jira (ADR-0013). O ADR-0013 já estabeleceu o padrão "a API enfileira um job e espera o resultado por um prazo curto" para a entrada na pipeline.

O cliente HTTP do MCP server desiste em 30 s. A fila `rules` do worker roda as varreduras de consistência, que podem ocupar o worker por minutos.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. Jobs no worker; a API enfileira e espera (padrão do ADR-0013), com fila própria para o julgamento | A chave da Claude API continua só no worker; a API continua sem ler o Jira; um lugar só para o julgamento, o consumo e o cache | Com o worker parado, `spec` e `save_spec` respondem 503; o texto da spec e o conteúdo da tarefa passam pelo Redis; mais uma conexão `QueueEvents` na API |
| B. Liberar `packages/ai` e a chave da Claude API na API | Sem depender do worker para salvar spec | Desfaz a decisão da 005; a chave passa a existir em dois serviços; a regra de fronteira de import deixa de valer |
| C. A API lê o Jira direto para o contexto | Mais simples para o contexto | Contradiz o ADR-0013 e a armadilha do AGENTS.md; não resolve o veredito da IA |

## Decisão

Opção A.

- **Veredito:** job `rule_conflict.check` na fila nova `conflicts` (para não esperar atrás das varreduras da fila `rules`), uma tentativa. A API espera até `RULE_CONFLICT_WAIT_MS` (padrão 25 s, sempre abaixo dos 30 s do cliente do MCP server). Fila fora, job que falhou ou prazo estourado → 503; a operação pode ser repetida. Estourado o prazo, o job que ainda não começou sai da fila, e o job leva o fim da espera (`expiresAt`): o worker descarta, sem chamar a Claude API, o que pegar depois dele (worker parado, fila acumulada). O job que já começou termina e guarda o veredito. Cada usuário tem um limite de validações por minuto (`RULE_CONFLICT_RATE_LIMIT_PER_USER_PER_MINUTE`, 20; pré-checagem e `save_spec` juntos): texto diferente é sempre uma chamada nova.
- **Cache do veredito:** o worker guarda o veredito no Redis por (tenant, hash do texto já redigido, versões das regras efetivas), por `RULE_CONFLICT_CACHE_TTL_SECONDS` (padrão 30 minutos). O `save_spec` do mesmo texto reaproveita o veredito da pré-checagem (feita pelo `spec-writer`, spec 011 › P9): uma chamada à Claude API por versão. Na spec, o texto julgado é o `spec.md` com os critérios de aceite e as tarefas novas do plano (`specConflictText`), montado igual nos dois lados. O veredito continua sendo do servidor; o plugin nunca o informa.
- **Contexto:** job `issue.context` na fila `workflow`, uma tentativa, esperado por `ISSUE_CONTEXT_WAIT_MS` (padrão 8 s). O worker lê descrição e comentários, passa a varredura de segredos e devolve o texto; não grava nada.
- **Dados no Redis:** a API apaga o job (dados e resultado) assim que lê o resultado, e o job que ninguém espera mais e ainda não começou sai da fila quando a API desiste. Os dois jobs levam o prazo da espera (`expiresAt`): o worker não roda o que pega depois dele e apaga o que termina depois dele (`apps/worker/src/specs/abandoned-jobs.ts`). O `removeOnComplete`/`removeOnFail` de 60 s ficou só como reserva: o BullMQ só aplica a idade quando outro job da mesma fila termina, e numa fila parada o job ficaria sem prazo (correção da quarta revisão da 011). O evento de fim de job leva o resultado ao histórico de eventos da fila: o da `conflicts` guarda cerca de 100 eventos (`CONFLICTS_EVENTS_MAX_LEN`); o da `workflow` segue o padrão do BullMQ (10 000), porque outras `Queue` dela gravariam o valor delas, e lá fica o resultado do `issue.context` (descrição e comentários, já redigidos) até ser aparado. Cada pedido do juiz à Claude API tem prazo de 60 s e nenhuma nova tentativa do SDK (`SPEC_CONFLICT_REQUEST_OPTIONS`): com o padrão do SDK (10 minutos e duas novas tentativas), um pico de lentidão prenderia as 4 vagas da fila. Nada disso vai para log nem para evento. O cache do veredito usa uma conexão própria do worker, que falha logo com o Redis fora (o julgamento segue sem ele). O cache do veredito fica pelo tempo dele (30 minutos) e guarda só os ids das versões de regra em conflito e as explicações do modelo; o texto julgado entra na chave como hash.
- O julgamento em si (regras comparadas, lotes, cache e consumo) fica em `packages/rules` (`checkRuleConflict`); o worker só registra o job.
- O consumo de toda chamada respondida é gravado em `ai_usage_records` (`rule_conflict_check`, com a tarefa) numa transação própria, também quando a resposta do modelo é descartada.

## Consequências

- **Positivas:** as fronteiras da 005 e do ADR-0013 continuam valendo; o julgamento interativo não compete com as varreduras; o custo por versão de spec cai à metade com o cache.
- **Negativas / riscos aceitos:** gerar e salvar spec dependem do worker e da Claude API (503 quando indisponíveis, ADR-0007 já aceitava isso); spec grande com muitas regras pode passar do prazo (a repetição costuma sair do cache, porque o worker termina o job mesmo depois de a API desistir); conteúdo do tenant transita pelo Redis enquanto a API espera; o resultado do `issue.context` fica no histórico de eventos da fila `workflow` até ser aparado; nos testes da API a fila é simulada, e o caminho completo só é exercitado no aceite.
- **O que precisaria acontecer para revermos:** o prazo de 25 s estourar com frequência em uso real (aí: prazo maior no cliente do MCP server só para essas rotas, ou resposta assíncrona com consulta); exigência de não passar conteúdo pelo Redis; execução dos agentes no servidor (ADR-0002 revisto).
