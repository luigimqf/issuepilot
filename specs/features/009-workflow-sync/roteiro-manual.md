# Feature 009 — Roteiro manual com o Jira e o GitHub reais (T33)

O que os testes com os adapters fake não provam: a transição e as labels na API real do Jira, a entrega real do webhook (JWT, `cloudId`), a reaplicação depois de uma mudança manual, o comentário e a desinstalação do GitHub App.

Ambiente: compose local, tenant `minha-empresa`, projeto de chave `KAN` (hoje com o nome `PAG`), repositório `luigimqf/branch-teste`. Anote em cada passo o que viu; o resultado vai para o Registro do `tasks.md`.

Os comandos de conferência usam este atalho (PowerShell, na raiz do repositório):

```powershell
function q($sql) { docker compose exec -T postgres psql -U postgres -d issue_pilot -c $sql }
$T = "(select id from tenants where slug = 'minha-empresa')"
```

## 0. Preparação

1. Compose no ar com o código da 009 (`docker compose ps`: api, worker, web e proxy `running`). Já está assim desde 2026-12-09.
2. Túnel ngrok no ar (confira antes dos passos 7 e 9: sem ele o Jira e o GitHub não entregam nada, e nada avisa), apontando para `localhost:3000`. O `.env` já tem `WEBHOOK_BASE_URL` com o túnel e as voltas do navegador em `localhost`.
3. Plugin: `pnpm --filter @issue-pilot/mcp-server bundle` (já rodado; versão 0.3.0) e `claude plugin validate ./plugin`.
4. Papel com `pipeline.execute`: o Tenant Admin não executa a pipeline. No console, em Usuários, dê a você mesmo também o papel **Tech Lead** (ou Developer). Sem isso, o passo 4 responde `Seu papel não permite executar a pipeline neste projeto.` O plugin guarda o perfil por 1 minuto; espere esse tempo antes de tentar de novo.

## 1. Webhook do Jira registrado

Estado de hoje no banco: a integração do Jira está `connected`, mas **sem webhook** (`webhook_external_ids` vazio, `webhook_jql` nulo). Sem ele, os passos 6 e 7 não recebem nada.

**Feito em 2026-12-10:** o webhook antigo (id 2, do tenant `roteiro-t27-ca83c1`, que bloqueava o registro) foi apagado no Jira, e o webhook de `minha-empresa` foi registrado. Com a URL única (ADR-0012), ele foi refeito no mesmo dia: hoje é o id 4, `project IN (KAN)`, em `/api/webhooks/jira`. Os itens abaixo só são necessários se a chave do projeto mudar de novo.

1. No console, em Projetos, edite `VAC`: apague a chave do Jira e salve; edite de novo, ponha `KAN` e salve. Cada mudança de chave refaz o webhook.
2. Confira:
   ```powershell
   q "select status, webhook_external_ids, webhook_jql, webhook_expires_at from integrations where tenant_id = $T and provider = 'jira'"
   ```
   **Esperado:** um id em `webhook_external_ids` e `webhook_jql` citando `KAN`.
3. Enquanto o webhook não estiver registrado, a tela Início mostra o aviso "Avisos do Jira" (`O Jira não está avisando sobre as mudanças nas tarefas.`); depois do registro, o item fica ok.
4. Se continuar vazio: `docker compose logs api --since 5m | Select-String -Pattern webhook` e me mande a linha (sem tokens).

## 2. Mapeamento de status

Hoje os 12 estados só têm label (`ip:<estado>`), nenhum status. No console, em Mapeamento de status (padrão da empresa ou do projeto `VAC`), mapeie com os três status do site gratuito:

| Estado | Status do Jira | Label |
|---|---|---|
| `ready` | Tarefas pendentes (To Do) | `ip:ready` |
| `spec_generating` | Em andamento (In Progress) | `ip:spec_generating` |
| `spec_review` | *(nenhum)* | `ip:spec_review` |
| `spec_approved` | Concluído (Done) | `ip:spec_approved` |

O site tem dois "Concluído" (ids 10004 e 10005); o do projeto `KAN` é o 10005. Desde 2026-12-10 a lista do padrão da empresa mostra de qual projeto é cada um ("Concluído (projeto KAN)"): escolha o do `KAN`, ou mapeie na sobreposição do projeto, que só lista os status dele. Os outros ficam como estão. `spec_review` sem status é de propósito (cenário "Estado sem status mapeado").

## 3. Tarefa de teste

A importação é da feature 010; aqui a tarefa entra à mão.

1. No Jira, crie uma tarefa no projeto `KAN` (qualquer título). Anote a chave (`KAN-<N>`).
2. Pegue o id numérico: com o Jira aberto no navegador, abra `https://<seu-site>.atlassian.net/rest/api/3/issue/KAN-<N>?fields=summary` e copie o campo `id`.
3. Grave a tarefa em `ready` (troque `<N>`, `<ID>` e `<seu-site>`):
   ```powershell
   q "insert into issues (id, tenant_id, project_id, external_provider, external_id, external_key, external_url, title, issue_type, state, state_changed_at, external_sync_status) select gen_random_uuid(), t.id, p.id, 'jira', '<ID>', 'KAN-<N>', 'https://<seu-site>.atlassian.net/browse/KAN-<N>', 'Roteiro manual 009', 'feature', 'ready', now(), 'synced' from tenants t join projects p on p.tenant_id = t.id and p.issue_tracker_project_key = 'KAN' where t.slug = 'minha-empresa'"
   ```
   **Esperado:** `INSERT 0 1`.

## 4. Transição válida sincroniza com o Jira

1. Na pasta de `branch-teste`: `claude --plugin-dir D:\issue-pilot\plugin` e `/issue-pilot:login` (confirme no console).
2. Peça: "Use a ferramenta `transition_issue` para levar KAN-<N> a `spec_generating`."
   **Esperado no CLI:** `Tarefa KAN-<N> agora está em spec_generating.`
3. **Esperado no Jira, em segundos:** status "Em andamento" e a label `ip:spec_generating`.
4. Confira:
   ```powershell
   q "select state, previous_state, external_sync_status, external_sync_error, last_synced_at from issues where tenant_id = $T"
   q "select event_type, actor_type, payload, occurred_at from domain_events where tenant_id = $T and event_type like 'issue.%' order by occurred_at desc limit 6"
   ```
   **Esperado:** `spec_generating`, `synced`; eventos `issue.transitioned` (ator `user`, `from: ready`) e `issue.external_synced` (id do status e labels aplicados).

## 5. Transições recusadas

Com a tarefa em `spec_generating`, peça pelo `transition_issue`:

1. Para `pr_draft`. **Esperado:** `Não é possível passar de spec_generating para pr_draft.`
2. Para `spec_review`, sem agente. **Esperado:** `Você não pode fazer esta transição.`
3. Para `spec_generating` numa chave que não existe (`KAN-99999`). **Esperado:** `Tarefa não encontrada.`

Em nenhum dos três o estado nem o Jira mudam.

## 6. Agente, estado sem status e troca de labels

1. Peça: "`transition_issue` de KAN-<N> para `spec_review` com `agent` = `spec-writer`."
   **Esperado no Jira:** a label vira `ip:spec_review` (a `ip:spec_generating` sai) e o status **continua** "Em andamento".
2. Peça a transição para `spec_approved` (sem agente).
   **Esperado no Jira:** status "Concluído", label `ip:spec_approved`, sem a `ip:spec_review`.
3. No evento `issue.transitioned` do item 1 (consulta do passo 4), **esperado:** ator `agent` e o seu usuário em `on_behalf_of_user_id`.

## 7. Webhook real e mudança manual no Jira

1. No Jira, mude o status da tarefa para "Tarefas pendentes" e apague a label `ip:spec_approved`.
   **Esperado, em segundos:** o Jira volta a "Concluído" com a label; `issues.state` continua `spec_approved`.
2. Edite só o título da tarefa no Jira (sem mexer em status nem label).
3. Mude o status de **outra** tarefa do `KAN`, que não está em `issues`.
4. Confira:
   ```powershell
   q "select provider, status, received_at from webhook_deliveries where tenant_id = $T order by received_at desc limit 10"
   q "select event_type, payload, occurred_at from domain_events where tenant_id = $T and event_type = 'issue.external_change_detected' order by occurred_at desc limit 3"
   ```
   **Esperado (desde 2026-12-10):** só **um** `issue.external_change_detected`, o do item 1; as transições feitas pelo `transition_issue` não geram esse evento. Entregas `jira` `processed` para a tarefa da pipeline (inclusive as geradas pela nossa própria sincronização, que não criam job novo) e `ignored` para os itens 2 e 3; um `issue.external_change_detected` do item 1. Nenhuma entrega `failed` nem 401 em `docker compose logs api --since 10m`.

## 8. Comentário

1. Peça: "Use `add_issue_comment` em KAN-<N> com o texto 'Teste do roteiro 009'."
   **Esperado no CLI:** `Comentário enviado para a tarefa KAN-<N>. Ele aparece no Jira em instantes.`
2. **Esperado no Jira:** o comentário aparece uma vez. Anote **quem aparece como autor** (a conta que conectou o Jira); a spec 012 tem uma dúvida sobre isso.
3. Eventos `issue.comment_requested` e `issue.comment_posted` (consulta do passo 4).

## 9. GitHub

1. Faça um push qualquer no branch padrão de `branch-teste`. **Esperado:** entrega `github` `processed`, como na 008.
2. **Por último, e só se quiser** (desfaz a conexão): no GitHub, em Settings → Applications, desinstale o App de desenvolvimento.
   **Esperado:** em Integrações, o GitHub aparece desconectado;
   ```powershell
   q "select status from integrations where tenant_id = $T and provider = 'github'"
   q "select actor_type, payload from domain_events where tenant_id = $T and event_type = 'integration.disconnected' order by occurred_at desc limit 1"
   ```
   mostram `disconnected` e ator `webhook` com `reason: installation_deleted`.
3. Reconecte o GitHub em Integrações e confira se `branch-teste` continua vinculado ao projeto. Anote o que acontecer: a spec não diz o que esperar do vínculo depois de reinstalar.

## 10. Opcionais (mexem no `.env` e reiniciam o worker)

Antes de reiniciar o worker, confira as filas (`docker compose exec redis redis-cli llen bull:rules:wait`, idem `bull:knowledge:wait`): as duas em 0.

**Timeout de `spec_generating`.** Ponha `SPEC_GENERATING_TIMEOUT_MINUTES=1` no `.env`, `docker compose up -d worker`, crie outra tarefa (passo 3), leve-a a `spec_generating` e espere o job (roda nos minutos múltiplos de 10). **Esperado:** volta a `ready`, evento `issue.transitioned` de ator `system` com `reason: timeout`, e o Jira volta a "Tarefas pendentes". Depois volte o valor para 120.

**Falha permanente e saúde.** Ponha `ISSUE_SYNC_BACKOFF_BASE_MS=1000` (as 8 tentativas levam cerca de 2 minutos em vez de 2 horas) e reinicie o worker. No Jira, crie o status "Aprovado" no quadro do `KAN`, mapeie `spec_approved` para ele, apague o status no Jira e leve uma tarefa a `spec_approved`. **Esperado:** depois das tentativas, `external_sync_status = failed` com `external_sync_error = status_not_found`; em Início, a saúde mostra o aviso `Mapeamento de status desatualizado: o status "Aprovado" não existe mais no Jira.` com `Atualize o mapeamento em Mapeamento de status.`; ao salvar o mapeamento com "Concluído", a tarefa sincroniza e o aviso some. Depois volte o valor para 60000.

## O que este roteiro não cobre

- Webhook de outro site (`cloudId` diferente) e webhook repetido: não dá para provocar à mão; ficam com os testes.
- Jira fora do ar (503): idem.

## Limpeza

A tarefa de teste pode ficar em `issues` (a tabela não tem `DELETE` para a aplicação). Se voltou a `.env`, reinicie o worker depois de conferir as filas.
