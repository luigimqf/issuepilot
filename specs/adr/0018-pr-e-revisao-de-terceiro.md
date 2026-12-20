# ADR-0018 — PR aberto em dois passos, revisão de terceiro decidida no worker

- **Status:** aceita
- **Data:** 2026-12-18
- **Decisor:** Luigi

## Contexto

A feature 014 fecha a pipeline: a aprovação do checkpoint 2 abre o PR draft, o checkpoint 3 o marca como pronto e os webhooks do GitHub levam a tarefa a `done` ou a `escalated`, ou registram o pedido de mudanças do revisor. Três restrições vêm de decisões anteriores:

- o código e a escrita da spec ficam no Claude Code do dev (ADR-0002, ADR-0015): o servidor nunca escreve uma versão de spec;
- a IA do servidor roda no worker (ADR-0014), e o webhook do GitHub precisa responder em segundos;
- o servidor confia no resultado dos gates, mas só abre o PR se o head da branch for o commit avaliado (ADR-0017).

A spec também pede que a falha ao abrir o PR deixe a tarefa em `impl_review`, com nova tentativa pelo `/issue-pilot:pr`.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. Aprovação do CP2 e abertura do PR em dois passos; eventos de PR decididos no worker; feedback do revisor aplicado pelo dev | Cada passo falha sozinho e pode ser repetido; a IA continua só no worker; a spec continua só do dev | Um estado a mais para guardar (CP2 aprovado); o delta do revisor depende de o dev rodar o `dev` |
| B. Uma rota só aprova e abre o PR; eventos de PR decididos na API, antes da resposta | Menos peças | A falha do GitHub desfaz a aprovação; o webhook esperaria o GitHub e a IA e passaria do prazo do GitHub |
| C. O servidor escreve o delta do revisor na spec | O cenário original da spec ("a spec ganha uma nova versão") vale ao pé da letra | O servidor passaria a escrever spec sem ler o código, contra a ADR-0015 |

## Decisão

Opção A.

- **Dois passos.** `POST /approvals` com `implementation` grava `issues.impl_approved_gate_cycle` e o `checkpoint.approved`, sem transição. `POST /pull-request` exige essa aprovação no ciclo atual, confere o head da branch no GitHub contra o commit dos gates, abre (ou reaproveita) o PR draft e faz `impl_review → pr_draft` na mesma transação. Voltar a `implementing` abre um ciclo novo e invalida a aprovação.
- **Descrição do PR.** O `pr-writer` escreve o título e o resumo. A ferramenta monta o resto sem modelo: critérios de aceite com a evidência do `acceptance-verifier`, relatório dos gates e link da tarefa. O servidor exige a chave da tarefa no título, passa a varredura de segredos e não grava título nem descrição.
- **Um PR por tarefa.** PR aberto é reaproveitado (volta a draft); PR fechado é substituído na mesma linha.
- **Eventos de PR no worker.** A API verifica a assinatura, acha o PR, grava a entrega e enfileira `webhook.process`. O worker decide pelo estado atual, com a tarefa travada: merge → `done` (em `in_code_review` e nos seis estados em que um PR pode estar aberto), fechamento em `in_code_review` → `escalated`, aprovação e reabertura só mudam o PR.
- **Feedback do revisor.** Mudanças pedidas em `in_code_review`: o worker lê a revisão no GitHub, julga com o motor do feedback (ADR-0014) e grava um feedback `reviewer`. A tarefa continua em `in_code_review`: quem a leva a `implementing` é o dev, com o `/issue-pilot:dev`, e só com mudanças pedidas (revisto em 2026-12-19; antes era o webhook, e o tempo até o dev perceber contava como implementação). Aceito, o feedback fica pendente de aplicação, e esse `/issue-pilot:dev` salva o delta (`save_spec` com o `feedbackId`, já em `implementing`, sem transição). `implementing → quality_check` espera esse delta.
- **O que o revisor não tem.** Regra `warning` não barra (não há a quem pedir justificativa); conflito com regra `blocker`, com trecho da base ou mudança de escopo deixam a tarefa em `in_code_review` sem delta, com aviso para o dev; não há override nem `ScopeChange`.
- **Fora de `in_code_review`, ou com um pedido do revisor ainda pendente de aplicação.** Mudanças pedidas não viram feedback: ficam como revisão pendente no PR, com aviso no status.

## Consequências

- **Positivas:** a falha do GitHub não desfaz a aprovação; o webhook responde rápido; a spec continua tendo um único autor; o commit publicado é o que passou pelos gates, na abertura e no checkpoint 3.
- **Negativas / riscos aceitos:** o texto do revisor (que pode trazer trecho de código colado) é gravado e julgado no servidor, depois da varredura de segredos; se a validação falhar nas três tentativas, a revisão fica só como aviso; depois do checkpoint 3 o servidor não confere commits novos; PR draft não existe em todo plano do GitHub, e a recusa vira falha de abertura; seis transições a mais para `done`, que pulam gates porque o código já entrou.
- **O que precisaria acontecer para revermos:** clientes pedindo que o revisor justifique `warning` ou peça override; necessidade de PR fora de draft (D7); exigência de conferir commits durante a revisão.
