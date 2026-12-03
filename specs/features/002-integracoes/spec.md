# Feature 002 — Integrações (Jira, GitHub) e mapeamento de status

- **Requisitos do PRD:** RF-005, RF-006
- **Status:** pronta para aprovação (decisões fechadas em 2026-12-01)
- **Aprovada por / em:** —

## Objetivo

Permitir que o Tenant Admin conecte Jira e GitHub por OAuth/instalação, sem lidar com tokens, e que o Admin ou o PO liguem cada estado da pipeline a um status ou label do Jira. Cria as interfaces `IssueTrackerProvider`, `GitProvider` e `WebhookHandler` e os adapters do MVP.

## Escopo

**Inclui**
- Interfaces em `packages/integrations` conforme o documento de visão:
  - `IssueTrackerProvider`: `listAssignedIssues(user, filters)`, `getIssue(id)`, `addComment(id, body)`, `transition(id, status)`, `setLabels(id, labels)`, `validateTemplate(issue)`, mais `listStatuses(projectKey)`.
  - `GitProvider`: `listRepositories`, `getFile(repo, path, ref)`, `createBranch`, `openPullRequest({ draft })`, `markReadyForReview`, `getReviewStatus`, `listReviewComments`.
  - `WebhookHandler`: `verify(request)`, `toDomainEvents(payload)`.
- Adapters `jira` (OAuth 2.0 3LO da Atlassian) e `github` (GitHub App).
- Criptografia de credenciais por tenant (envelope encryption) e registro de webhooks.
- Tela **Integrações**: conectar, testar conexão, desconectar.
- Tela **Mapeamento de status**: para cada um dos 12 estados, escolher status do Jira e/ou labels; padrão do tenant e sobreposição por projeto.
- Fakes dos adapters para testes.
- Seed do mapeamento padrão só com labels (`ip:<estado>` para os 12 estados) na criação do tenant, com backfill para tenants já existentes.

**Não inclui**
- Outros fornecedores (ClickUp, Linear, GitLab etc.).
- Processamento dos webhooks recebidos (feature 009) e transições efetivas (feature 009).

## Comportamento esperado

```gherkin
Funcionalidade: Integrações e mapeamento de status

  Cenário: Conectar Jira
    Dado que sou Tenant Admin
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Jira conectado."
    E a integração aparece como "Conectada" com o site do Jira
    E um evento "integration.connected" é gravado

  Cenário: Credenciais nunca saem da API
    Dado uma integração conectada
    Quando chamo GET /integrations
    Então a resposta não contém token nem segredo

  Cenário: Autorização cancelada no fornecedor
    Quando cancelo a autorização na tela do Jira
    Então volto à tela de Integrações com "A conexão com o Jira foi cancelada."

  Cenário: Escopos insuficientes
    Dado que o Jira concedeu escopos a menos
    Quando a conexão termina
    Então a integração fica "Com erro" listando os escopos que faltam

  Cenário: Testar conexão com token revogado
    Dado uma integração com Jira cujo token foi revogado
    Quando clico em "Testar conexão"
    Então vejo "Não foi possível acessar o Jira. Reconecte a integração."

  Cenário: Instalar GitHub App
    Quando clico em "Conectar GitHub" e instalo o app na organização "acme"
    Então a integração GitHub aparece como "Conectada"

  Cenário: Apenas admin conecta
    Dado que sou PO
    Quando chamo POST /integrations/jira/oauth/start
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Mapear estado para status e label
    Dado o Jira conectado
    Quando ligo "spec_review" ao status "Em análise" com a label "ip:spec-review" e salvo
    Então vejo "Mapeamento salvo."
    E GET /status-mappings devolve esse mapeamento

  Cenário: Estado sem status e sem label
    Quando tento salvar "quality_check" sem status e sem label
    Então vejo "Escolha um status ou informe ao menos uma label."

  Cenário: Mapeamento por projeto sobrepõe o do tenant
    Dado o padrão do tenant "spec_review" → "Em análise"
    E o projeto "Pagamentos" com "spec_review" → "Revisão técnica"
    Quando consulto o mapeamento efetivo de "Pagamentos"
    Então "spec_review" aponta para "Revisão técnica"
```

## Interface

- **Telas/mockups:** `design/telas/integracoes.html`, `design/telas/mapeamento-de-status.html` (a criar)
- **Endpoints (do contrato):** `GET /integrations`, `POST /integrations/{provider}/oauth/start`, `GET /integrations/{provider}/oauth/callback`, `POST /integrations/{integrationId}/test`, `DELETE /integrations/{integrationId}`, `GET /integrations/issue-tracker/statuses`, `GET|PUT /status-mappings`
- **Entidades afetadas:** `Integration`, `StatusMapping`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Botão Jira | Conectar Jira |
| Botão GitHub | Conectar GitHub |
| Ajuda da tela | Conecte as ferramentas que sua equipe já usa. Você não precisa copiar tokens: autorize na própria ferramenta. |
| Sucesso | {Fornecedor} conectado. |
| Cancelado | A conexão com o {Fornecedor} foi cancelada. |
| Teste falhou | Não foi possível acessar o {Fornecedor}. Reconecte a integração. |
| Escopos faltando | Faltam permissões: {escopos}. Reconecte e aceite todas as permissões. |
| Botão desconectar | Desconectar |
| Confirmação desconectar | A pipeline vai parar de sincronizar com o {Fornecedor}. Deseja continuar? |
| Mapeamento salvo | Mapeamento salvo. |
| Mapeamento inválido | Escolha um status ou informe ao menos uma label. |
| Rótulos dos estados | Aguardando PO (needs_info) · Pronta (ready) · Gerando spec (spec_generating) · Revisão do plano (spec_review) · Plano aprovado (spec_approved) · Implementando (implementing) · Verificando qualidade (quality_check) · Revisão da implementação (impl_review) · PR em rascunho (pr_draft) · Em code review (in_code_review) · Concluída (done) · Escalada (escalated) |

## Decisões registradas

- Só Jira Cloud no MVP (OAuth 2.0 3LO).
- Q13: credenciais criptografadas com AWS KMS (envelope encryption, chave de dados por tenant).
- Estados exibidos no mapeamento como "nome pt-BR (técnico)", ex. "Revisão do plano (spec_review)".
- O webhook do Jira é registrado na conexão e assina criação e edição de tarefas (consumidos na feature 010); o GitHub App assina push, pull_request e pull_request_review.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
