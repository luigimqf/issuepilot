# language: pt
# Fonte: specs/product.md (RF-007) e specs/features/004-perfil-empresa-templates/spec.md.

Funcionalidade: Perfil da empresa e perfil do projeto
  Como PO ou Tech Lead
  Quero registrar os dados da empresa e o perfil técnico de cada projeto
  Para que isso entre em toda spec

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Salvar perfil da empresa
    Dado que sou PO
    Quando adiciono o termo "Repasse" ao glossário e o critério de DoD "Documentação atualizada"
    Então vejo "Perfil da empresa salvo."

  Cenário: Tech Lead não edita perfil da empresa
    Dado que sou Tech Lead
    Quando chamo PUT /company-profile
    Então recebo 403 com code "FORBIDDEN"

  Cenário: Salvar perfil do projeto
    Dado que sou Tech Lead no projeto "Pagamentos"
    Quando informo stack "Node 20 + NestJS", teste "pnpm test", lint "pnpm lint", build "pnpm build"
    Então vejo "Perfil do projeto salvo."

  Cenário: Repositório com perfil próprio
    Dado que sou Tech Lead no projeto "Pagamentos"
    E "acme/payments" vinculado a "Pagamentos"
    E "acme/web" vinculado a "Pagamentos"
    Quando personalizo o perfil de "acme/web" com stack "Next.js" e teste "pnpm test"
    Então vejo "Perfil do repositório salvo."
    E "acme/web" aparece com perfil próprio e "acme/payments" com o perfil do projeto
