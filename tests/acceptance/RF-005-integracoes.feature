# language: pt
# Fonte: specs/product.md (RF-005) e specs/features/002-integracoes/spec.md.
# Rodam com os adapters fake de integração (INTEGRATIONS_PROVIDER=fake, só com NODE_ENV=test).

Funcionalidade: Integrações com Jira e GitHub
  Como Tenant Admin
  Quero conectar Jira e GitHub com um clique, sem lidar com tokens
  Para que a pipeline leia tarefas e abra PRs

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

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
    Dado que sou Tenant Admin
    Quando cancelo a autorização na tela do Jira
    Então volto à tela de Integrações com "A conexão com o Jira foi cancelada."

  Cenário: Escopos insuficientes
    Dado que sou Tenant Admin
    E que o Jira concedeu escopos a menos
    Quando a conexão termina
    Então a integração fica "Com erro" listando os escopos que faltam

  Cenário: Conta do Jira com acesso a mais de um site
    Dado que sou Tenant Admin
    E que minha conta do Jira tem acesso a dois sites e nenhum está conectado no tenant
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Sua conta do Jira tem acesso a mais de um site. Remova o acesso do issue-pilot aos outros sites em id.atlassian.com e conecte de novo."
    E nenhuma integração Jira é gravada no meu tenant

  Cenário: Reconexão do Jira com uma conta sem acesso ao site conectado
    Dado que sou Tenant Admin
    E o Jira com erro no site "acme.atlassian.net"
    E que minha conta do Jira só tem acesso ao site "beta.atlassian.net"
    Quando clico em "Reconectar" e autorizo no Jira
    Então volto à tela de Integrações com "Esta conta do Jira não tem acesso ao site já conectado (acme.atlassian.net). Para trocar de site, desconecte o Jira e conecte de novo."
    E a integração Jira continua no site "acme.atlassian.net"

  Cenário: Conectar o Jira em outro site depois de desconectar
    Dado o padrão do tenant "spec_review" → "Em análise", sem labels
    E o Jira desconectado do site "acme.atlassian.net"
    E que sou Tenant Admin
    E que minha conta do Jira só tem acesso ao site "beta.atlassian.net"
    Quando clico em "Conectar Jira" e autorizo no Jira
    Então volto à tela de Integrações com "Jira conectado no site beta.atlassian.net. Os status do mapeamento eram do site anterior e foram limpos; escolha os status de novo em Mapeamento de status."
    E "spec_review" fica sem status e com a label "ip:spec_review"

  Cenário: Testar conexão com token revogado
    Dado que sou Tenant Admin
    E uma integração com Jira cujo token foi revogado
    Quando clico em "Testar conexão"
    Então vejo "Não foi possível acessar o Jira. Reconecte a integração."

  Cenário: Instalar GitHub App
    Dado que sou Tenant Admin
    Quando clico em "Conectar GitHub" e instalo o app na organização "acme"
    Então a integração GitHub aparece como "Conectada"

  Cenário: Instalação do GitHub já conectada a outro tenant
    Dado que sou Tenant Admin
    E que a instalação do GitHub App na organização "acme" já está conectada a outro tenant
    Quando instalo o app na organização "acme" pelo meu tenant
    Então volto à tela de Integrações com "Esta instalação do GitHub já está conectada a outra conta do issue-pilot."
    E nenhuma integração GitHub é gravada no meu tenant

  Cenário: Pedido de instalação do GitHub aguardando o dono da organização
    Dado que sou Tenant Admin
    E que não sou dono da organização "acme" no GitHub
    Quando clico em "Conectar GitHub" e peço a instalação do app
    Então volto à tela de Integrações com "Pedido enviado ao dono da organização no GitHub. Depois da aprovação, clique em Conectar GitHub de novo."
    E a integração GitHub continua não conectada

  Cenário: Desconectar o GitHub desinstala o app
    Dado que sou Tenant Admin
    E o GitHub conectado na organização "acme"
    Quando clico em "Desconectar" e confirmo
    Então o app do issue-pilot é desinstalado da organização "acme"
    E a integração aparece como "Desconectada"
    E um evento "integration.disconnected" é gravado

  Cenário: Webhook do Jira só para projetos mapeados
    Dado o Jira conectado
    E os projetos "PAG" e "CRM" mapeados no tenant
    Quando o webhook do Jira é registrado
    Então o filtro do webhook é "project IN (PAG, CRM)"

  Cenário: Apenas admin conecta
    Dado que sou PO
    Quando chamo POST /integrations/jira/oauth/start
    Então recebo 403 com code "FORBIDDEN"
