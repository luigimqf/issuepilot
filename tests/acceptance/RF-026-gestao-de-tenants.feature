# language: pt
# Fonte: specs/product.md (RF-026) e specs/features/001-tenancy-rbac/spec.md.
# Os slugs ganham um sufixo por execução (o banco de teste guarda execuções anteriores).

Funcionalidade: Gestão de tenants pelo Platform Admin
  Como Platform Admin
  Quero criar um tenant e convidar seu primeiro Tenant Admin
  Para que a empresa comece a usar o issue-pilot

  Cenário: Platform Admin cria tenant
    Dado que sou Platform Admin
    Quando rodo "pnpm platform:create-tenant --name Acme --slug acme --admin admin@acme.com"
    Então a organização WorkOS é criada, os 5 papéis base existem e o convite é enviado

  Cenário: Script de plataforma sem token
    Quando rodo "pnpm platform:create-tenant" sem PLATFORM_ADMIN_TOKEN válido
    Então vejo "Token de plataforma inválido." e nada é criado

  Cenário: Platform Admin não lê dados de negócio
    Dado o tenant "Acme" com um usuário Tenant Admin
    E que sou Platform Admin
    Quando chamo GET /users com o contexto de "Acme"
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Slug em uso
    Dado o tenant "acme" existente
    Quando crio outro tenant com slug "acme"
    Então recebo 409 com a mensagem "Este identificador já está em uso."

  Cenário: Tenant suspenso
    Dado o tenant "Acme" com um usuário Tenant Admin
    E que o Platform Admin suspendeu o tenant "Acme"
    Quando um usuário de "Acme" chama qualquer rota, inclusive GET /me
    Então recebe 403 com code "TENANT_SUSPENDED"
