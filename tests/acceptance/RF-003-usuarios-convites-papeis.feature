# language: pt
# Fonte: specs/product.md (RF-003) e specs/features/001-tenancy-rbac/spec.md.
# "Convidar com papel restrito a projeto" depende da lista de projetos (feature 003) na tela.
# "Desativar usuário revoga tokens de CLI" depende dos tokens de CLI (feature 007) e a parte do
# /issue-pilot:list de "Admin informa a conta do Jira" depende da feature 010: ficam pendentes até lá.

Funcionalidade: Usuários, convites e papéis
  Como Tenant Admin
  Quero convidar pessoas por e-mail e atribuir papéis, no tenant inteiro ou por projeto
  Para que cada um veja e faça só o que precisa

  Contexto:
    Dado o tenant "Acme" com um projeto "Pagamentos"

  # A UI só oferece "Tenant inteiro" até a API de projetos (feature 003); a regra é coberta pela API.
  @depende-003 @fixme
  Cenário: Convidar com papel restrito a projeto
    Dado que sou Tenant Admin
    Quando convido "ana@acme.com" como Developer no projeto "Pagamentos"
    Então vejo "Convite enviado para ana@acme.com."
    E ao aceitar, Ana tem a permissão "pipeline.execute" só em "Pagamentos"
    E um evento "invitation.created" é gravado

  Cenário: E-mail inválido no convite
    Dado que sou Tenant Admin
    Quando convido "ana@"
    Então vejo "Informe um e-mail válido."

  Cenário: Convite duplicado
    Dado que sou Tenant Admin
    E um convite pendente para "ana@acme.com"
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

  @depende-007 @fixme
  Cenário: Desativar usuário revoga tokens de CLI
    Dado Ana com dois tokens de CLI ativos
    Quando o Tenant Admin desativa Ana
    Então os dois tokens são revogados e o próximo comando dela no CLI falha

  @depende-010 @fixme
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
    Dado que sou Tenant Admin
    Quando defino o limite de iterações como 0
    Então vejo "O limite precisa estar entre 1 e 10."
