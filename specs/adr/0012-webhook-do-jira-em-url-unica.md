# ADR-0012 — Webhook do Jira em URL única do app

- **Status:** aceita
- **Data:** 2026-12-10
- **Decisor:** Luigi
- **Substitui:** a parte do Jira do ADR-0008 (`POST /webhooks/jira/{integrationId}`)

## Contexto

O ADR-0008 pôs o id da integração na URL do webhook do Jira, para o tenant sair da rota. No roteiro manual da feature 009 (2026-12-10), o Jira recusou o registro:

> Only a single URL per user is allowed to be registered via REST API.

O Jira aceita uma URL de webhook por conta e app. Com a URL por integração, a mesma conta do Jira que conecta o mesmo site em dois tenants (ou o webhook que sobrou de uma integração antiga) impede o segundo registro, e a integração fica conectada sem webhook.

O ADR-0008 descartou a URL única porque "o Jira não manda `cloudId` no payload". O roteiro manual da 002 (T27) mostrou que o `cloudId` vem no JWT da entrega (`context.cloudId`, já exigido pelo `JiraWebhookHandler.verify`) e que o corpo traz `matchedWebhookIds`, os ids dos webhooks que casaram com o evento.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. URL única `POST /webhooks/jira`; tenant por `context.cloudId` + `matchedWebhookIds` | Sem conflito de URL; mesma forma do GitHub | Muda a rota e o contrato; o tenant passa a depender do corpo, que o JWT do app não cobre (ver Consequências) |
| B. Manter a URL por integração e recusar a segunda conexão da mesma conta no mesmo site | Sem mudança de rota | Impede um uso legítimo (dois tenants no mesmo site); a API não tem como saber de antemão que a conta já registrou em outro tenant |
| C. Aceitar o limite e documentar | Nenhum trabalho | Integração conectada que não recebe nada |

## Decisão

Opção A.

- A URL registrada no Jira é sempre `<WEBHOOK_BASE_URL>/webhooks/jira`.
- `POST /webhooks/jira` verifica o JWT (`JIRA_OAUTH_CLIENT_SECRET`, `iss` = client id, `context.cloudId`) antes de ler o banco. Depois acha as integrações do Jira não desconectadas com `external_account_id` = `cloudId` e algum id de `matchedWebhookIds` em `webhook_external_ids`, por uma função `SECURITY DEFINER` que só devolve `(tenant_id, integration_id)`.
- Uma entrega pode casar com webhooks de mais de um tenant (dois tenants no mesmo site): ela é gravada e enfileirada em cada um. A idempotência continua por `X-Atlassian-Webhook-Identifier`, dentro de cada tenant.
- Entrega sem `matchedWebhookIds`, ou cujos ids não são de nenhuma integração ativa daquele site: 200, ignorada, sem gravar nada (sem tenant não há onde gravar). Isso cobre o webhook órfão de um site ou de uma conexão anterior.
- A rota `POST /webhooks/jira/{integrationId}` deixa de existir. Não há produção ainda; no ambiente local, o webhook registrado com a URL antiga é refeito à mão.

## Consequências

- **Positivas:** dois tenants podem conectar o mesmo site com a mesma conta; o registro deixa de falhar por URL; uma rota por fornecedor, sem parâmetro.
- **Negativas / riscos aceitos:** o tenant sai de um campo do corpo (`matchedWebhookIds`); se o Jira deixar de mandá-lo, as entregas passam a ser ignoradas (a saúde não mostra isso). O id de webhook precisa ser único por site e app; se dois tenants do mesmo site guardarem o mesmo id, a entrega vai para os dois.
- **Risco aceito (revisão independente da 009, 2026-12-10):** o JWT da entrega autentica o app e o site (`iss`, `context.cloudId`), mas não cobre o corpo nem o header `X-Atlassian-Webhook-Identifier`: não tem `qsh` nem hash do corpo (claims anotadas no Registro da T27 da 002), e vale 15 minutos (`exp` = `iat` + 900 s). Quem capturar um JWT pode reenviá-lo nesse prazo com outro corpo (outros `matchedWebhookIds`, outra tarefa) e outro identificador, só para o mesmo site. O impacto é limitado: o worker relê a tarefa no Jira antes de escrever e só reaplica o mapeamento, então o pior caso é uma sincronização a mais ou uma entrega gravada à toa. O mesmo valia para a rota antiga, com o id da integração na URL. Opção não implementada: aceitar cada `jti` uma vez só (ou só com o mesmo identificador e o mesmo hash do corpo), guardado no Redis até o `exp`.
- **O que precisaria acontecer para revermos:** a Atlassian mudar o corpo das entregas ou o limite de uma URL por conta.
