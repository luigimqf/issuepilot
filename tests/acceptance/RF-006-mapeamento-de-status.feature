# language: pt
# Fonte: specs/product.md (RF-006) e specs/features/002-integracoes/spec.md.
# O cenário por projeto usa a API; o seletor de escopo da tela (feature 003) é coberto em tests/e2e/mapeamento-projeto.spec.ts.

Funcionalidade: Mapeamento de status
  Como PO
  Quero ligar cada estado da pipeline a um status ou label do Jira
  Para que o quadro reflita o andamento real sem trabalho manual

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Mapear estado para status e label
    Dado o Jira conectado
    E que sou Tenant Admin
    Quando ligo "spec_review" ao status "Em análise" com a label "ip:spec-review" e salvo
    Então vejo "Mapeamento salvo."
    E GET /status-mappings devolve esse mapeamento

  Cenário: Estado sem status e sem label
    Dado o Jira conectado
    E que sou Tenant Admin
    Quando tento salvar "quality_check" sem status e sem label
    Então vejo "Escolha um status ou informe ao menos uma label."

  Cenário: Mapeamento padrão do tenant precisa dos 12 estados
    Quando salvo o mapeamento padrão do tenant só com "spec_review"
    Então recebo 400 com a mensagem "O mapeamento padrão precisa ter os 12 estados."
    E o mapeamento padrão continua com os 12 estados

  Cenário: Labels continuam salváveis com o Jira desconectado
    Dado o padrão do tenant "spec_review" → "Em análise"
    E o Jira desconectado
    E que sou Tenant Admin
    Quando adiciono a label "pronta" em "ready" e salvo
    Então vejo "Mapeamento salvo."
    E "spec_review" continua com o status "Em análise"

  Cenário: Mapeamento por projeto sobrepõe o do tenant
    Dado o padrão do tenant "spec_review" → "Em análise"
    E o projeto "Pagamentos" com "spec_review" → "Revisão técnica"
    Quando consulto o mapeamento efetivo de "Pagamentos"
    Então "spec_review" aponta para "Revisão técnica"
