# Feature 001 — Multi-tenant, identidade e RBAC

- **Requisitos do PRD:** RF-001, RF-002, RF-003, RF-026
- **Status:** aprovada
- **Aprovada por / em:** Luigi, 2026-12-01

## Objetivo

Criar a fundação de isolamento por tenant (Postgres RLS), o login no console via WorkOS, os 5 papéis base com permissões restritas por projeto, convites por e-mail e o log de eventos append-only. Toda feature seguinte depende desta.

## Escopo

**Inclui**
- Tabelas `tenants`, `users`, `roles`, `role_assignments`, `invitations`, `domain_events` e `projects` (só o schema; API na 003) com RLS e papéis de banco (`app_user`, `migrator`, `platform_admin`).
- Cliente de `packages/db` que define `app.tenant_id` por transação.
- Escritor de `DomainEvent` (usado por todas as features) e trigger que impede `UPDATE`/`DELETE`.
- Login no console com WorkOS AuthKit; resolução de tenant pela organização WorkOS.
- Guard de RBAC na API (`x-permission` do contrato, com escopo de projeto).
- Tela **Usuários e papéis**: listar, convidar, atribuir/remover papel, desativar usuário, revogar convite.
- Criação de tenant pelo Platform Admin via API (`POST /platform/tenants`) e script `pnpm platform:create-tenant`, com seed dos 5 papéis (o mapeamento de status padrão é semeado pela feature 002, dona da tabela).
- Campo "Conta do Jira" por usuário (preenchido por e-mail ou pelo Admin).
- Seção **Configurações da pipeline** (Tenant Admin): limite de iterações dos gates (1–10, padrão 3) e quem decide mudança de escopo (`po_only` padrão / `po_or_tech_lead`).
- `GET /me`, `GET /tenant`, `GET /roles`.

**Não inclui**
- Papéis customizados, papel Gestão, SSO/SAML, SCIM.
- Console do Platform Admin (fora do MVP; usa o script).
- Tokens de CLI (feature 007).
- Tela de Auditoria (feature 015).

## Comportamento esperado

```gherkin
Funcionalidade: Isolamento multi-tenant e controle de acesso

  Cenário: Usuário só vê dados do próprio tenant
    Dado os tenants "Acme" e "Globex", cada um com um usuário
    E que estou autenticado como Tenant Admin de "Acme"
    Quando listo os usuários
    Então vejo apenas os usuários de "Acme"

  Cenário: Recurso de outro tenant pelo id
    Dado que estou autenticado em "Acme"
    Quando faço GET /users/{id} de um usuário de "Globex"
    Então recebo 404 com code "NOT_FOUND"

  Cenário: Banco sem tenant definido
    Dado uma conexão com o papel "app_user" sem "app.tenant_id"
    Quando ela consulta "users"
    Então nenhuma linha é retornada

  Cenário: Evento é imutável
    Dado um evento gravado em "domain_events"
    Quando o papel "app_user" tenta UPDATE ou DELETE nele
    Então o banco recusa a operação

  Cenário: Login no console
    Dado que sou membro da organização WorkOS ligada a "Acme"
    Quando faço login
    Então vejo a tela inicial de "Acme" com o menu do meu papel

  Cenário: Autenticado sem tenant
    Dado que me autentiquei no WorkOS sem pertencer a nenhum tenant
    Quando acesso o console
    Então vejo "Você ainda não foi convidado para nenhuma empresa."

  Cenário: Convidar com papel restrito a projeto
    Dado que sou Tenant Admin
    Quando convido "ana@acme.com" como Developer no projeto "Pagamentos"
    Então vejo "Convite enviado para ana@acme.com."
    E, ao aceitar, Ana tem a permissão "pipeline.execute" só em "Pagamentos"
    E um evento "invitation.created" é gravado

  Cenário: E-mail inválido no convite
    Quando convido "ana@"
    Então vejo "Informe um e-mail válido."

  Cenário: Convite duplicado
    Dado um convite pendente para "ana@acme.com"
    Quando convido "ana@acme.com" de novo
    Então vejo "Já existe um convite pendente para este e-mail."

  Cenário: Sem permissão para gerenciar usuários
    Dado que sou Tech Lead
    Quando chamo POST /invitations
    Então recebo 403 com code "FORBIDDEN"
    E o menu "Usuários e papéis" não aparece para mim

  Cenário: Último Tenant Admin
    Dado que sou o único Tenant Admin
    Quando removo meu papel de Tenant Admin
    Então vejo "O tenant precisa ter pelo menos um Tenant Admin."

  Cenário: Convite expirado
    Dado um convite enviado há 8 dias
    Quando a pessoa tenta aceitá-lo
    Então vê "Este convite expirou. Peça um novo ao administrador."

  Cenário: Desativar usuário revoga tokens de CLI
    Dado Ana com dois tokens de CLI ativos
    Quando o Tenant Admin desativa Ana
    Então os dois tokens são revogados e o próximo comando dela no CLI falha

  Cenário: Admin informa a conta do Jira
    Dado que o Jira não expôs o e-mail de Ana
    Quando o Tenant Admin informa a conta Jira de Ana
    Então as tarefas atribuídas a essa conta passam a aparecer no /issue-pilot:list de Ana

  Cenário: Configurações da pipeline
    Dado que sou Tenant Admin
    Quando defino o limite de iterações como 5 e "PO ou Tech Lead" para decidir mudanças de escopo
    Então vejo "Configurações salvas."
    E um evento "tenant.settings_updated" é gravado

  Cenário: Limite de iterações inválido
    Quando defino o limite de iterações como 0
    Então vejo "O limite precisa estar entre 1 e 10."

  Cenário: Platform Admin cria tenant
    Dado que sou Platform Admin
    Quando rodo "pnpm platform:create-tenant --name Acme --slug acme --admin admin@acme.com"
    Então a organização WorkOS é criada, os 5 papéis base existem e o convite é enviado

  Cenário: Script de plataforma sem token
    Quando rodo "pnpm platform:create-tenant" sem PLATFORM_ADMIN_TOKEN válido
    Então vejo "Token de plataforma inválido." e nada é criado

  Cenário: Platform Admin não lê dados de negócio
    Dado que sou Platform Admin
    Quando chamo GET /users com o contexto de "Acme"
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Slug em uso
    Dado o tenant "acme" existente
    Quando crio outro tenant com slug "acme"
    Então recebo 409 com a mensagem "Este identificador já está em uso."
```

## Interface

- **Telas/mockups:** `design/telas/usuarios-e-papeis.html` (a criar)
- **Endpoints (do contrato):** `GET /me`, `GET|PATCH /tenant` (configurações da pipeline), `GET /roles`, `GET /users`, `PATCH /users/{userId}`, `POST /users/{userId}/role-assignments`, `DELETE /role-assignments/{assignmentId}`, `GET|POST /invitations`, `DELETE /invitations/{invitationId}`, `GET|POST /platform/tenants`, `PATCH /platform/tenants/{tenantId}`
- **Entidades afetadas:** `Tenant`, `User`, `Role`, `RoleAssignment`, `Invitation`, `DomainEvent`

## Textos da interface

| Onde | Texto |
|---|---|
| Título da tela | Usuários e papéis |
| Botão principal | Convidar pessoa |
| Campo e-mail | E-mail corporativo |
| Campo papel (ajuda) | O papel define o que a pessoa pode ver e fazer. Restrinja a um projeto se ela não precisar do tenant inteiro. |
| Sucesso do convite | Convite enviado para {email}. |
| Erro de e-mail | Informe um e-mail válido. |
| Convite duplicado | Já existe um convite pendente para este e-mail. |
| Último admin | O tenant precisa ter pelo menos um Tenant Admin. |
| Sem tenant | Você ainda não foi convidado para nenhuma empresa. |
| Nomes dos papéis | Tenant Admin · Tech Lead · PO / PM · Developer · Auditor |
| Convite expirado | Este convite expirou. Peça um novo ao administrador. |
| Campo conta Jira | Conta do Jira (preencha só se o vínculo automático por e-mail não funcionar) |
| Seção configurações | Configurações da pipeline |
| Campo limite | Tentativas automáticas de correção antes de escalar para o dev |
| Campo escopo | Quem decide mudanças de escopo: Só o PO · PO ou Tech Lead |
| Configurações salvas | Configurações salvas. |
| Limite inválido | O limite precisa estar entre 1 e 10. |

## Decisões registradas

- Q12: tenant criado só pelo Platform Admin, via `pnpm platform:create-tenant` (script de operação que chama `POST /platform/tenants`); sem console de plataforma no MVP.
- Convites expiram em 7 dias.
- Desativar um usuário revoga todos os tokens de CLI dele.
- Q9: conta do Jira vinculada por e-mail; quando o Jira oculta o e-mail, o Admin informa a conta na tela de Usuários.
- Platform Admin se autentica com `PLATFORM_ADMIN_TOKEN` (segredo estático no Secrets Manager, rotacionável); rotas `/platform/*` aceitam só esse token.
- Login do console via `IdentityProvider` (adapter WorkOS); testes usam um adapter fake habilitado só com `IDENTITY_PROVIDER=fake` e `NODE_ENV=test`.
- Configurações do tenant (limite de iterações dos gates, quem decide mudança de escopo) ficam nesta feature, na seção "Configurações da pipeline" da tela Usuários e papéis, só para Tenant Admin.

## Perguntas em aberto

<!-- O agente NÃO deve implementar nada que dependa de um item desta lista. -->

Nenhuma.
