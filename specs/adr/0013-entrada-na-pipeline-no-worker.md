# ADR-0013 — A entrada na pipeline roda no worker; a API enfileira e espera

- **Status:** aceita
- **Data:** 2026-12-10
- **Decisor:** Luigi

## Contexto

A feature 010 traz as tarefas do Jira para a pipeline e valida a Definition of Ready. Três gatilhos precisam da mesma regra: o webhook do Jira (tarefa criada ou editada), o `/issue-pilot:list` (importação sob demanda das tarefas do dev) e `POST /issues/{issueKey}/dor-validation`.

O webhook já é processado no worker (job `webhook.process`, feature 009). Os outros dois são requisições à API que o dev espera terminar: o `list` precisa devolver as tarefas já importadas e revalidadas.

Restrições: a constituição diz que a sincronização com o issue tracker é assíncrona, no worker; a regra de negócio não pode existir em dois lugares; e não há pacote que a API e o worker compartilhem com acesso ao banco e aos adapters ao mesmo tempo (`packages/domain` não faz I/O, `packages/db` e `packages/integrations` não se conhecem).

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. Job no worker; a API enfileira e espera o resultado por um prazo curto (`QueueEvents` do BullMQ) | A regra fica num lugar só; a API continua sem ler o Jira nem decidir a DoR; o mesmo job serve ao webhook | Uma conexão a mais com o Redis na API; com o worker parado ou lento, a lista sai do banco com um aviso |
| B. A API lê o Jira e decide a DoR na requisição; o worker faz o mesmo no webhook | Resposta sem depender do worker | A orquestração (ler o Jira, gravar, enfileirar sincronização e comentário) fica duplicada na API e no worker |
| C. Pacote novo (`packages/workflow`) com a orquestração, usado pelos dois | Sem duplicação | Pacote novo na arquitetura da constituição, com dependência de `db`, `domain` e `integrations`; mais uma fronteira de import para manter |

## Decisão

Opção A.

- Jobs na fila `workflow`: `issue.intake` (uma tarefa, pela chave) e `issues.intake.assigned` (as tarefas atribuídas a um usuário). O job do webhook (`webhook.process`) chama a mesma função da entrada para os eventos `issue.created` e `issue.updated`.
- `GET /issues?assignee=me` enfileira `issues.intake.assigned` e espera até `ISSUE_INTAKE_WAIT_MS` (padrão: 8 s). `POST /issues/{issueKey}/dor-validation` enfileira `issue.intake` e espera pelo mesmo prazo.
- A resposta da lista sempre sai do banco. O campo `sync.status` diz o que aconteceu com a importação: `ok`, `skipped` (não era `assignee=me`), `account_not_linked`, `tracker_unavailable` ou `timeout`. Fila fora do ar conta como `timeout`: a lista nunca falha por causa da fila.
- A revalidação que não termina no prazo responde 503: quem chamou pediu o resultado, não o que já estava no banco.
- O job do `list` tem uma tentativa só: o dev está esperando, e a próxima chamada refaz a leitura.

## Consequências

- **Positivas:** a entrada e a DoR têm uma implementação; a API não ganha código de leitura do Jira; os testes da regra ficam no worker, com o fake do Jira.
- **Negativas / riscos aceitos:** o `list` depende do worker para trazer tarefas novas (com o worker parado, mostra o que está no banco e o aviso "Não foi possível consultar o Jira agora. A lista pode estar desatualizada."); a API abre uma conexão `QueueEvents`; nos testes da API a fila é simulada, e o caminho completo só é exercitado no aceite.
- **O que precisaria acontecer para revermos:** o prazo de 8 s estourar com frequência em uso real (fila `workflow` ocupada por sincronizações), ou outra rota da API precisar da mesma regra sem poder esperar um job. Nesses casos, a opção C (pacote compartilhado) volta à mesa.
