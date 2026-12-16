# Feature 010 — Entrada na pipeline, Definition of Ready e comandos de consulta

- **Requisitos do PRD:** RF-015, RF-016
- **Status:** implementada em 2026-12-10, com o roteiro manual (Jira e Claude Code reais) feito no mesmo dia (T34; os passos estão na T34 de `tasks.md` e o resultado, no Registro)
- **Aprovada por / em:** Luigi, 2026-12-10

## Objetivo

Trazer as tarefas do Jira para a pipeline, validar a Definition of Ready contra o template do tipo (`needs_info` ou `ready`, com comentário ao PO quando falta algo) e dar ao dev os comandos `/issue-pilot:list`, `/issue-pilot:show` e `/issue-pilot:status`.

## Escopo

**Inclui**
- Importação/atualização de `issues` a partir de webhooks do Jira (criada, editada, atribuída) e sob demanda no `list`, só para tarefas com a label `issue-pilot` em projeto mapeado.
- Validação da DoR: seções obrigatórias do template do tipo (`IssueTrackerProvider.validateTemplate`). Os critérios do perfil da empresa não são conferidos aqui (P2).
- Comentário no Jira listando os campos faltando; nova validação quando a tarefa é editada.
- Vínculo do assignee do Jira com o `User` (Q9).
- Comandos `plugin/commands/list.md` (filtros `--status`, `--type`), `show.md`, `status.md`.
- Ferramentas MCP `list_issues`, `get_issue` e `get_issue_status` (P5).
- Próximo passo sugerido por estado no `status`.

**Não inclui**
- Geração de spec (feature 011).
- Spec atual, histórico de feedback, gates e PR no `show` e no `status`: cada um chega com a feature que cria a tabela (011 a 014; P4).

## Comportamento esperado

```gherkin
Funcionalidade: Entrada na pipeline e consulta de tarefas

  Cenário: Tarefa sem a label não entra
    Quando o PO cria "PAG-40" sem a label "issue-pilot"
    Então "PAG-40" não entra na pipeline e nenhum comentário é feito

  Cenário: Label adicionada depois
    Dado "PAG-40" sem a label
    Quando o PO adiciona a label "issue-pilot"
    Então a DoR roda e "PAG-40" entra em "ready" ou "needs_info"

  Cenário: Tarefa completa fica pronta
    Dado o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    Quando o PO cria "PAG-42" do tipo feature, com a label "issue-pilot" e as três seções preenchidas na descrição
    Então "PAG-42" entra na pipeline em "ready"
    E um evento "issue.dor_validated" é gravado

  Cenário: Tarefa incompleta volta ao PO
    Quando o PO cria "PAG-43" do tipo feature sem "Critérios de aceite"
    Então "PAG-43" fica em "needs_info"
    E um comentário no Jira diz "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite."

  Cenário: PO completa a tarefa
    Dado "PAG-43" em "needs_info"
    Quando o PO preenche "Critérios de aceite" no Jira
    Então "PAG-43" vai para "ready"

  Cenário: Tipo sem template
    Dado que não há template para "spike"
    Quando o PO cria "PAG-44" do tipo spike
    Então "PAG-44" fica em "needs_info" com o comentário "Não há template configurado para Spike. Fale com o PO responsável pelos templates."

  Cenário: Listar minhas tarefas com filtros
    Dado bugs e features atribuídos a mim em vários estados
    Quando rodo "/issue-pilot:list --status ready --type bug"
    Então vejo só os bugs em "ready" atribuídos a mim, com chave, título, tipo, prioridade e estado

  Cenário: Lista vazia
    Quando rodo "/issue-pilot:list" sem tarefas atribuídas
    Então vejo "Nenhuma tarefa atribuída a você nos projetos a que você tem acesso."

  Cenário: Filtro inválido
    Quando rodo "/issue-pilot:list --status pronto"
    Então vejo "Estado inválido: pronto. Use um destes: needs_info, ready, spec_generating, ..."

  Cenário: Ver tarefa
    Quando rodo "/issue-pilot:show --id PAG-42"
    Então vejo a tarefa, a spec atual (se houver), o histórico de feedback e o estado

  Cenário: Status e próximo passo
    Dado "PAG-42" em "spec_review"
    Quando rodo "/issue-pilot:status --id PAG-42"
    Então vejo "Estado: spec_review (checkpoint 1). Próximo passo: Revise a spec e rode /issue-pilot:approve --id PAG-42 ou /issue-pilot:feedback --id PAG-42 \"...\"."

  Cenário: Tarefa editada depois da spec
    Dado "PAG-42" em "spec_review" com a v1
    Quando o PO edita a descrição no Jira
    Então o estado não muda
    E o "/issue-pilot:status --id PAG-42" mostra "A tarefa foi alterada no Jira depois da spec v1. Considere regenerar com /issue-pilot:spec."

  Cenário: Tarefa sem acesso
    Quando rodo "/issue-pilot:show --id FIN-7" de um projeto a que não tenho acesso
    Então vejo "Tarefa não encontrada."
```

## Interface

- **Telas/mockups:** nenhuma (saída do CLI)
- **Endpoints (do contrato):** `GET /issues`, `GET /issues/{issueKey}`, `GET /issues/{issueKey}/status`, `POST /issues/{issueKey}/dor-validation`
- **Entidades afetadas:** `Issue`, `IssueTemplate` e `CompanyProfile` (leitura), `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Comentário DoR | Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: {campos}. |
| Comentário sem template | Não há template configurado para {tipo}. Fale com o PO responsável pelos templates. |
| Lista vazia | Nenhuma tarefa atribuída a você nos projetos a que você tem acesso. |
| Filtro inválido | Estado inválido: {valor}. Use um destes: {estados}. |
| Filtro de tipo inválido | Tipo inválido: {valor}. Use um destes: feature, bug, chore, spike. |
| Não encontrada | Tarefa não encontrada. |
| Aviso da lista — sem conta vinculada | Sua conta do Jira ainda não está vinculada. Vincule em {APP_URL}/minha-conta. |
| Aviso da lista — Jira fora do ar ou prazo estourado | Não foi possível consultar o Jira agora. A lista pode estar desatualizada. |
| Comentário tipo não suportado | O tipo {tipo} não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike. |
| Linha do status | Estado: {estado} ({checkpoint}). Próximo passo: {texto} — "(checkpoint n)" só em `spec_review` (1), `impl_review` (2) e `pr_draft` (3) |
| Sincronização pendente (spec 009) | O status no Jira ainda está sendo atualizado. |
| Pendência bloqueante (spec 008) | Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver. |
| Alterada após spec | A tarefa foi alterada no Jira depois da spec v{n}. Considere regenerar com /issue-pilot:spec. |
| Próximo passo — needs_info | Aguarde o PO completar a tarefa no Jira. Faltam os campos: {campos}. |
| Próximo passo — needs_info sem template | Não há template configurado para {tipo}. Fale com o PO responsável pelos templates. |
| Próximo passo — ready | Rode /issue-pilot:spec --id {key}. |
| Próximo passo — spec_generating | A spec está sendo gerada. Aguarde o /issue-pilot:spec terminar. |
| Próximo passo — spec_review | Revise a spec e rode /issue-pilot:approve --id {key} ou /issue-pilot:feedback --id {key} "...". |
| Próximo passo — spec_approved | Rode /issue-pilot:dev --id {key}. |
| Próximo passo — implementing | A implementação está em andamento. |
| Próximo passo — quality_check | Os quality gates estão rodando. |
| Próximo passo — impl_review | Revise a implementação e rode /issue-pilot:approve --id {key} ou /issue-pilot:feedback --id {key} "...". |
| Próximo passo — pr_draft | Confira o PR {url} e rode /issue-pilot:approve --id {key}. |
| Próximo passo — in_code_review | Aguarde a revisão do PR {url}. |
| Próximo passo — done | Tarefa concluída. Nada a fazer. |
| Próximo passo — escalated | Veja o relatório dos gates e rode /issue-pilot:dev --id {key}. |

## Decisões registradas

- Q1: entram só tarefas de projeto Jira mapeado com a label `issue-pilot`; a DoR roda por webhook (criação/edição) e no `/issue-pilot:list`.
- Q9: vínculo por e-mail; fallback manual pelo Admin (feature 001). **Desde a 016 (2026-12-15, ADR-0016):** no lugar do Admin, cada usuário vincula a própria conta em Minha conta, e o aviso da lista aponta para lá. O vínculo por e-mail não vale para quem desvinculou a própria conta, e ficar sem vínculo não tira a pessoa do lugar de responsável.
- O template é lido das seções `##` da descrição (feature 004).
- A DoR só checa a presença e o preenchimento das seções obrigatórias (sem IA).
- Tarefa editada no Jira em `needs_info`/`ready` é revalidada; depois disso o estado não muda, `externallyUpdatedSinceSpec` fica verdadeiro e o `/issue-pilot:status` avisa.
- Remover a label `issue-pilot` de uma tarefa em andamento não a tira da pipeline (registra evento).
- Deixado pronto pela 007 (2026-12-08; corrigido em 2026-12-10): `list_issues` está registrada no MCP server (`apps/mcp-server/src/tools/pending.ts`) e responde "Esta ferramenta ainda não está disponível nesta versão do plugin." depois da verificação comum; a implementação entra aqui, tirando-a de `pending.ts`. `get_issue_context` continua em `pending.ts` até a 011. O cenário "MCP server aplica o tenant do token" de `RF-011-login-cli.feature` (com `list_issues`) está com `@depende-010 @fixme` e os steps como pendentes em `steps/cli.steps.ts`: passa a valer nesta feature. A API aceita o token de CLI em qualquer rota (mesmo `UserAuth` do console, com `auth.via`, `auth.cliTokenId` e `auth.agent`); para o ator do evento, `actorOf(auth)` em `apps/api/src/common/guards/actor.ts`.
- Deixado pronto pela 008 (2026-12-08): `ConfigHealthService` é exportado pelo módulo `config-health` da API; `blockingChecks(tenantId, repositoryId, { pluginVersion })` devolve os itens bloqueantes pendentes do repositório e `assertNoBlocking` recusa com 422 `CONFIG_INCOMPLETE` (corpo com `blocking`, schema `ConfigIncomplete` do contrato). Nenhuma das duas confere permissão: quem chama já autorizou a ação. O MCP server já traduz `CONFIG_INCOMPLETE` para o texto da spec 008 (`apps/mcp-server/src/messages.ts`) e manda a versão do plugin em `pluginVersion` só no `get_config_health`. A checagem `issue_templates.definition_of_ready` da saúde só confere se a DoR está configurada (perfil da empresa ou campo obrigatório em template); a avaliação da DoR por tarefa é desta feature.
- Deixado pronto pela 009 (2026-12-09): a tabela `issues` existe (migração `0014_issues`, `issuesRepo` em `@issue-pilot/db`). Quem transiciona chama `decideTransition` (`packages/domain/src/workflow/state-machine.ts`) e grava com `issuesRepo.applyTransition` na mesma transação (estado + `issue.transitioned`; devolve `null` se outra transição venceu); depois do commit, `WorkflowQueue.enqueueSync` (token `WORKFLOW_QUEUE`) pede a sincronização com o Jira. `WorkflowService` (módulo `workflow` da API) é exportado. A importação grava com `issuesRepo.insertIssue` (a sincronização nasce `pending`). `POST /webhooks/jira` (URL única, ADR-0012) já verifica assinatura, acha o tenant pelo site e pelo webhook, cuida da idempotência e enfileira `webhook.process`; hoje `JiraWebhookHandler.toDomainEvents` só emite `issue.status_changed`/`issue.labels_changed` e o resto fica `ignored`: os eventos de tarefa criada, editada e atribuída entram aqui (no handler e em `apps/worker/src/workflow/webhook-events.ts`). O texto "O status no Jira ainda está sendo atualizado." é do `/issue-pilot:status` desta feature (`Issue.externalSyncStatus === "pending"`). `toIssue` (`apps/api/src/modules/workflow/mappers.ts`) recebe o responsável já lido (`assignee`, objeto `User` sem os papéis; nulo sem responsável): a listagem lê os responsáveis de uma vez, sem uma consulta por tarefa. Comentários ao PO usam `WorkflowQueue.enqueueComment` (o texto só vive no job; rejeita se a fila estiver fora). **Cuidado com `updated_at` (revisão de 2026-12-10):** a varredura `issues.sync.sweep` acha as sincronizações paradas pela função `issues_pending_sync(before)`, que compara `issues.updated_at` (`external_sync_status = 'pending'` e `updated_at` há mais de 15 minutos). Se a importação ou a edição vinda do Jira desta feature atualizar `updated_at` (título, responsável, campos da DoR), cada edição adia a varredura daquela tarefa. Ao tocar em `updated_at` fora da sincronização, troque o critério da função por uma coluna própria (ex. `external_sync_requested_at`, gravada por `applyTransition`, `markSyncPending` e `requeueFailedSync`), com migração e down.

- 2026-12-10 — propostas P1 a P11 do agente, aceitas por Luigi ("prossiga") antes do plano:
  - P1: nova transição `ready → needs_info` (ator sistema), para a tarefa `ready` que deixa de cumprir a DoR depois de editada. Entra no glossário, na máquina de estados e nos testes (23 transições).
  - P2: a DoR valida só as seções obrigatórias do template do tipo. Os critérios de `CompanyProfile.definitionOfReady` são frases livres e não são conferidos aqui; seguem como contexto da spec (011).
  - P3: o tipo do Jira vira `IssueType` por uma tabela fixa de nomes, sem diferenciar maiúsculas nem acentos: Story, História, Feature, Funcionalidade → `feature`; Bug, Defeito → `bug`; Task, Tarefa, Chore → `chore`; Spike → `spike`. Tipo fora da tabela (Epic, subtarefa, personalizado) não entra na pipeline e recebe um comentário, uma vez só.
  - P4: `GET /issues/{issueKey}` e `/status` saem com `spec: null`, `feedback: []`, `pullRequest: null` e sem gates; cada feature seguinte (011 a 014) preenche a sua parte. A 010 grava `external_updated_at`. O cenário "Tarefa editada depois da spec" fica completo no `.feature`, com `@depende-011 @fixme`.
  - P5: ferramentas MCP novas de leitura, `get_issue` e `get_issue_status`, para o `show` e o `status`. `get_issue_context` continua na 011 (contrato, spec 011 e `pending.ts`); a nota "Deixado pronto pela 007" abaixo foi corrigida.
  - P6: `GET /issues`, `GET /issues/{issueKey}` e `/status` para qualquer usuário autenticado, só nos projetos em que ele tem algum papel (ou papel no tenant inteiro); fora disso, 404 "Tarefa não encontrada.". `assignee=any` segue o mesmo limite (o CLI só usa `me`). `POST /issues/{issueKey}/dor-validation` exige `pipeline.execute` no projeto, relê a tarefa no Jira e responde 409 fora de `needs_info`/`ready`; nenhum comando a chama (fica na API).
  - P7: o `/issue-pilot:list` importa sob demanda, dentro da requisição e com prazo curto, só com `assignee=me`: lê no Jira as tarefas atribuídas ao dev com a label `issue-pilot` nos projetos mapeados, importa as novas e revalida as que estão em `needs_info`/`ready`. O vínculo por e-mail acontece na importação (e-mail do responsável = e-mail de um `User` ativo; grava `issue_tracker_account_id`). Sem conta vinculada, ou com o Jira fora do ar, a lista mostra o que já está no banco, com um aviso.
  - P8: próximo passo dos outros seis estados (textos na tabela acima).
  - P9: o comentário da DoR é feito quando a tarefa entra em `needs_info` e, depois, só quando a lista de campos faltando muda.
  - P10: label removida grava `issue.opt_in_label_removed` (ator `webhook`), em qualquer estado; a tarefa continua na pipeline e continua sendo revalidada.
  - P11: a leitura das seções ignora acentos, além de maiúsculas ("Criterios de aceite" casa com "Critérios de aceite").
- 2026-12-10 — plano aprovado por Luigi, com: ADR-0013 (o `/issue-pilot:list` e a revalidação enfileiram a entrada no worker e esperam o job; a API não lê o Jira nem decide a DoR); os textos novos da tabela acima (avisos da lista, tipo não suportado, filtro de tipo inválido, linha do status, próximo passo sem template); o código novo não aumenta o acoplamento ao Jira, e a refatoração para um segundo tracker fica em `docs/roadmap.md` › 5.
- O que mudou na execução (2026-12-10):
  - A entrada na pipeline roda só no worker (ADR-0013): jobs `issue.intake` e `issues.intake.assigned` na fila `workflow`, e o `webhook.process` para tarefa criada ou editada. A API enfileira e espera até `ISSUE_INTAKE_WAIT_MS` (8 s). Só a primeira página do `GET /issues?assignee=me` pede a importação; as seguintes só leem o banco.
  - O webhook não carrega o conteúdo da tarefa: o evento traz a chave e os nomes dos campos alterados, e a entrada relê a tarefa no Jira. Mudança só de status ou de labels que não sejam a `issue-pilot` (é o que a nossa sincronização gera) não dispara a entrada.
  - `issues` ganhou `dor_result` (`passed`, `missing_fields`, `no_template`) e `external_sync_requested_at` (migração `0016_issue_intake`); a varredura das sincronizações passou a comparar essa coluna. `Issue` ganhou `dorResult` no contrato.
  - Tarefa em `needs_info` cuja DoR já passava (está lá por outro motivo, como a mudança de escopo da 012) só volta a `ready` por uma edição no Jira, nunca por uma consulta do `list`.
  - O `list` também revalida as tarefas do dev em `needs_info`/`ready` que não vieram na busca do Jira (a label saiu, por exemplo), até 50 por chamada.
  - O comentário de tipo não suportado é publicado direto pela entrada, uma vez (evento `issue.intake_skipped`); os da DoR usam o job `issue.comment` da 009 e gravam `issue.comment_requested` com `reason: dor`.
  - O vínculo por e-mail grava `user.issue_tracker_account_linked` (só o id do usuário). Dev sem conta vinculada não importa nada pelo `list`: a primeira tarefa dele entra pelo webhook (que traz o e-mail) ou depois que o Admin informa a conta.
  - `IssueStatus` ganhou `key` e `notices`; `blockingHealthChecks` traz as pendências bloqueantes do projeto da tarefa, as mesmas de `GET /config-health?projectId=` (só informa): as do tenant e do projeto uma vez, e as de cada repositório com o `repositoryId` dele. Com alguma pendência, o `/issue-pilot:status` mostra o texto "Pendência bloqueante (spec 008)" da tabela acima.
  - Na revalidação (`dor-validation`), se a tarefa sumiu do Jira a resposta também é 503.
  - O próximo passo por estado e a linha do status ficam em `packages/contracts` (`issueNextStep`, `issueStatusLine`); o domínio guarda a decisão da entrada (`planIntake`), a tabela de tipos e os três textos de comentário.
  - Plugin 0.4.0, com `list_issues`, `get_issue`, `get_issue_status` e os comandos `list`, `show` e `status`.
  - O fake do Jira guarda tarefas e comentários numa pasta (`INTEGRATIONS_FAKE_DIR`, só em teste), para a API, o worker e o aceite verem o mesmo Jira.
  - **Textos fora da tabela original, aprovados por Luigi em 2026-12-10** (a linha da lista e as do `show` vistas no roteiro manual; os demais, na aprovação do fechamento):
    - `needs_info` sem lista de campos (mudança de escopo da 012): "Aguarde o PO completar a tarefa no Jira."
    - `pr_draft` e `in_code_review` antes de a 014 gravar o endereço do PR: "Confira o PR e rode /issue-pilot:approve --id {key}." e "Aguarde a revisão do PR."
    - Revalidação fora de `needs_info`/`ready` (409): "A Definition of Ready só é validada em tarefas em needs_info ou ready."
    - Revalidação que não terminou (503): "Não foi possível validar a tarefa agora. Tente de novo em instantes."
    - Linha da lista: "- {chave} | {título} | tipo: {tipo} | prioridade: {prioridade} | estado: {estado}", com "sem prioridade" quando a tarefa não tem.
    - `show`: "Título", "Tipo", "Prioridade", "Estado", "Responsável" ("sem responsável"), "Endereço", "Campos faltando", "Spec: ainda não gerada.", "Feedback: nenhum." e "Pull request: ainda não aberto."
- Depois da revisão independente (P4e, 2026-12-10), pedido por Luigi:
  - `blockingHealthChecks` deixou de repetir as checagens do tenant e do projeto (integrações) uma vez por repositório. Na segunda revisão, passou a ser a avaliação do projeto inteiro numa leitura só (abaixo).
  - A linha do `/issue-pilot:status` sai num bloco de dados: em `needs_info`, o próximo passo traz os rótulos dos campos do template, que são conteúdo do tenant. Os avisos (sincronização pendente, pendência bloqueante) ficam fora do bloco.
  - O job `issues.intake.assigned` é deduplicado por usuário enquanto espera ou roda: dois `list` seguidos do mesmo dev esperam o mesmo job e, com o worker parado, acumula no máximo um job por dev. Terminado o job, o próximo `list` cria outro.
  - A label de opt-in adicionada ou removida também é reconhecida quando o changelog traz `fromString` ou `toString` nulo ou ausente (tarefa sem nenhuma label antes ou depois): vale como lista vazia.
- Depois da segunda revisão independente (P4e, 2026-12-10), pedido por Luigi ("corrigir ressalvas"):
  - A entrada trava a linha da tarefa (`SELECT … FOR UPDATE`) entre a leitura e a gravação. Duas entradas da mesma tarefa ao mesmo tempo (duas edições seguidas no Jira, ou um webhook junto com um `list`) rodam uma depois da outra: a segunda já vê o resultado da DoR gravado pela primeira e não repete o comentário nem o `issue.dor_validated`. Uma transição pedida durante a entrada espera o fim dela.
  - `issue.opt_in_label_removed` é gravado uma vez por entrega do webhook (payload com `deliveryId`): a entrega processada de novo depois de uma falha não duplica o evento.
  - `blockingHealthChecks` é a avaliação do projeto da tarefa com todos os repositórios dele, numa transação só (a mesma de `GET /config-health?projectId=`, só os itens bloqueantes pendentes): cada item de repositório vem com o `repositoryId` dele, e um repositório desvinculado no meio da consulta não faz o `status` responder 404. Sem repositório vinculado, a lista continua vazia.
  - O adapter do Jira recusa montar uma tarefa sem o endereço do site (`siteUrl`): o endereço da tarefa nunca sai relativo.
  - O comentário da DoR pedido pelo worker segue a regra da API: se o `issue.comment_requested` não for gravado depois de o job entrar na fila, o job é retirado.
- Limites conhecidos (2026-12-10):
  - Tarefa em `needs_info` por falta de template não é revalidada quando o PO cria o template; só na próxima edição no Jira ou no próximo `list` do responsável.
  - Tarefa cujo responsável não tem usuário vinculado entra na pipeline, mas não aparece no `list` de ninguém.
  - Com o worker parado, o `list` mostra o que está no banco e o aviso "Não foi possível consultar o Jira agora. A lista pode estar desatualizada.".
  - Tarefa apagada ou movida de projeto no Jira continua na pipeline como estava.
  - O tipo vem de uma tabela fixa de nomes (P3). Site do Jira sem os tipos Bug ou Spike (o do roteiro manual só tem Tarefa, História e Epic) não consegue criar tarefa `bug` nem `spike`, e os templates desses tipos não são usados. A saída é o mapeamento de tipos configurável por tenant, fora desta feature (`docs/roadmap.md` › 5).

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
