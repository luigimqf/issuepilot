# ADR-0017 — Gates na máquina do dev, decisão no servidor

- **Status:** aceita
- **Data:** 2026-12-16; verificação de segurança revista em 2026-12-17
- **Decisor:** Luigi

## Contexto

A feature 013 roda quatro quality gates depois de cada implementação e só deixa a tarefa chegar ao checkpoint 2 com todos aprovados. O código do cliente não vai ao backend (ADR-0002), então quem executa os gates é o Claude Code do dev. Falta definir o que fica de cada lado quando há correção automática, limite de iterações, sessão interrompida e ferramenta ausente, e o que impede um push antes da hora.

Dois fatos pesam na escolha: o texto que conduz os agentes é interpretado por um modelo, que pode errar a contagem ou o commit; e o header que identifica o agente é autodeclarado.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. O plugin executa; o servidor guarda cada resultado e decide o estado com os quatro do mesmo commit | Uma regra só de decisão, testável e auditável; o modelo não conta iterações; a sessão interrompida é retomada pelo que está gravado | O servidor confia no resultado recebido; mais chamadas por iteração |
| B. O plugin executa e também decide, informando só o estado final | Menos chamadas | A decisão fica no texto interpretado pelo modelo; sem histórico por gate; retomada depende da memória da sessão |
| C. O servidor decide na primeira falha, sem esperar os outros gates | Corta trabalho numa iteração perdida | Cada iteração revela um problema por vez e o limite estoura mais cedo; os gates em paralelo chegariam com a tarefa em outro estado |

## Decisão

Opção A.

- **Execução.** O comando `/issue-pilot:dev` conduz o ciclo e cada gate é um subagente. O que precisa ser exato é das ferramentas do MCP server: commit avaliado, iteração, versão da spec, base da comparação e execução dos scanners. O modelo não informa nenhum deles.
- **Decisão.** Os quatro gates sempre rodam. Com os quatro resultados do mesmo commit, o servidor decide numa transação com a tarefa travada: algum `error` → `escalated`; todos `passed` → `impl_review`; alguma falha → `implementing`, ou `escalated` com a iteração no limite do tenant.
- **Commit único.** Se o commit muda no meio da iteração, os resultados anteriores deixam de contar e os quatro rodam de novo, sem gastar iteração.
- **Ciclo.** A contagem de iterações recomeça ao entrar em `implementing` vindo de checkpoint ou de `escalated`. `gate_cycle` separa as execuções de cada contagem.
- **Conferência do resultado.** O servidor recusa o resultado que contradiz os próprios achados (aprovado com achado crítico, critério de aceite sem item). Isso pega erro do modelo, não fraude.
- **Segurança sem instalação (2026-12-17).** A primeira versão exigia o gitleaks e o osv-scanner na máquina do dev, e a falta deles só aparecia depois da implementação inteira, como gate em `error`. O plugin passa a trazer a própria verificação: formatos de segredo nos commits da branch e consulta direta à API pública do osv.dev com os pacotes dos lockfiles que a branch mudou. Os dois programas são usados se existirem, porque cobrem mais. O que o plugin não sabe ler aparece no relatório como não verificado, sem reprovar; o osv.dev fora do ar é `error`.
- **Conteúdo.** Resumo e achados levam só referência (`arquivo:linha`, nome do teste), nunca código, e passam pela varredura de segredos antes de gravar.
- **Hook.** Um `PreToolUse` do plugin barra `git push` e abertura de PR da branch da tarefa enquanto os gates não passam. Ele usa o mesmo cliente da API e o mesmo cofre do MCP server, num segundo arquivo do pacote do plugin. É conveniência, não garantia: alias, script e terminal fora do Claude Code escapam.

## Consequências

- **Positivas:** estado e histórico num lugar só; retomada sem depender da sessão; a 014 tem o commit aprovado para comparar com o head da branch antes de abrir o PR, que é a garantia real.
- **Negativas / riscos aceitos:** um dev pode registrar um resultado falso (ADR-0002); cada iteração custa os quatro gates mesmo quando o primeiro falha; com o servidor fora, o hook bloqueia o push da branch da tarefa; a verificação própria reconhece menos formatos de segredo que o gitleaks, e a lista é nossa para manter; nomes e versões dos pacotes do cliente vão da máquina do dev para o osv.dev (nunca o código); dois devs podem ver achados diferentes, conforme o que têm instalado.
- **O que precisaria acontecer para revermos:** exigência de gates à prova de adulteração (execução no servidor ou no CI do cliente); custo por iteração alto demais nos pilotos.
