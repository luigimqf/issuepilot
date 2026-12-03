# language: pt
# Fonte: specs/product.md (RF-002) e specs/features/001-tenancy-rbac/spec.md.
# No e2e, o login do WorkOS é simulado pelo adapter fake de identidade (IDENTITY_PROVIDER=fake, NODE_ENV=test).

Funcionalidade: Autenticação no console
  Como usuário do console
  Quero entrar com minha conta corporativa
  Para acessar o tenant da minha empresa

  Cenário: Login no console
    Dado o tenant "Acme" com um usuário Tenant Admin
    E que sou membro da organização WorkOS ligada a "Acme" como Tenant Admin
    Quando faço login
    Então vejo a tela inicial de "Acme" com o menu do meu papel

  Cenário: Autenticado sem tenant
    Dado que me autentiquei no WorkOS sem pertencer a nenhum tenant
    Quando acesso o console
    Então vejo "Você ainda não foi convidado para nenhuma empresa."
