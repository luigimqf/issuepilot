# ADR-0008 — Rotas e verificação de webhooks por fornecedor

- **Status:** aceita; a rota do Jira foi substituída pelo ADR-0012 (URL única `POST /webhooks/jira`)
- **Data:** 2026-12-04
- **Decisor:** Luigi

## Contexto

O contrato previa uma rota genérica `POST /webhooks/{provider}/{integrationId}`, com assinatura verificada pelo "segredo da integração" (`integrations.webhook_secret_encrypted`). Essa rota não funciona com os fornecedores do MVP:

- **GitHub App:** URL e segredo de webhook ficam no registro do app e valem para todas as instalações. Não dá para ter uma URL nem um segredo por cliente. Toda entrega traz `installation.id` no payload e é assinada com HMAC-SHA256 (`X-Hub-Signature-256`) usando o segredo do app.
- **Jira Cloud (OAuth 2.0 3LO):** o app registra webhooks por site via `POST /rest/api/3/webhook`, com URL escolhida pelo app (na mesma base URL do app). A entrega vem com um JWT no `Authorization` assinado com o *client secret* do app, não com um segredo nosso. Esses webhooks expiram em 30 dias e precisam de renovação (`PUT /rest/api/3/webhook/refresh`).

Nos dois casos a assinatura é do app, e não da integração.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A. Rota genérica `/webhooks/{provider}/{integrationId}` | Uniforme | Impossível no GitHub (URL única por app); segredo por integração não existe em nenhum dos dois |
| B. `/webhooks/{provider}` para os dois, tenant resolvido pelo payload | Uniforme | Jira não manda `cloudId` no payload; depender do domínio em `self` é frágil |
| C. Uma rota por fornecedor: `/webhooks/github` (tenant pela instalação) e `/webhooks/jira/{integrationId}` (tenant pela rota) | Segue o modelo de cada fornecedor; tenant resolvido sem heurística | Duas rotas e dois verificadores |

## Decisão

Opção C.

- `POST /webhooks/github`: verifica `X-Hub-Signature-256` com `GITHUB_APP_WEBHOOK_SECRET` (comparação em tempo constante, corpo cru) **antes** de ler o banco. Depois resolve o tenant por `installation.id` via função `SECURITY DEFINER` que só devolve `(tenant_id, integration_id)`. Uma instalação aponta para no máximo um tenant (índice único entre tenants em `integrations (provider, external_account_id)` para GitHub não desconectado).
- `POST /webhooks/jira/{integrationId}`: verifica o JWT com `JIRA_OAUTH_CLIENT_SECRET`. O tenant vem do `integrationId`. A URL é montada com `WEBHOOK_BASE_URL` (vazio = `API_URL`) para permitir túnel no desenvolvimento local.
- Idempotência por `X-GitHub-Delivery` / `X-Atlassian-Webhook-Identifier` em `webhook_deliveries`.
- Entrega válida para integração inexistente ou desconectada: 200, ignorada, sem gravar nada (sem tenant não há onde gravar).
- O worker renova os webhooks do Jira antes de vencerem (feature 002).
- `integrations.webhook_secret_encrypted` sai do modelo de dados.

## Consequências

- **Positivas:** funciona com a configuração real dos dois fornecedores; o segredo fica em um lugar só (Secrets Manager); o tenant nunca vem de dado não verificado.
- **Negativas / riscos aceitos:** vazamento do segredo do app afeta todos os tenants (rotação = trocar no GitHub/Atlassian e no Secrets Manager); a função `SECURITY DEFINER` é mais um ponto que lê sem tenant; os webhooks do Jira deixam de chegar se a renovação falhar por mais de 30 dias (vira erro da integração e alerta).
- **O que precisaria acontecer para revermos:** novo fornecedor com segredo por integração (o padrão C acomoda: nova rota) ou mudança da Atlassian no esquema de assinatura.
