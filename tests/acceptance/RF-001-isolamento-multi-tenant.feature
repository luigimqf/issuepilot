# language: pt
# Fonte: specs/product.md (RF-001) e specs/features/001-tenancy-rbac/spec.md.
# Os cenários de projetos usam a API de projetos (feature 003).

Funcionalidade: Isolamento multi-tenant
  Como Tenant Admin
  Quero que os dados da minha empresa fiquem isolados dos de outras empresas
  Para cumprir compliance e LGPD

  Contexto:
    Dado os tenants "Acme" e "Globex", cada um com um projeto e um usuário Tenant Admin

  Cenário: Usuário só vê dados do próprio tenant
    Dado que estou autenticado como Tenant Admin de "Acme"
    Quando listo os usuários
    Então vejo apenas os usuários de "Acme"

  Cenário: Recurso de outro tenant pelo id
    Dado que estou autenticado como Tenant Admin de "Acme"
    Quando faço PATCH /users/{id} de um usuário de "Globex"
    Então recebo 404 com code "NOT_FOUND"

  Cenário: Usuário só vê projetos do próprio tenant
    Dado que estou autenticado como Tenant Admin de "Acme"
    Quando listo os projetos
    Então vejo apenas o projeto de "Acme"

  Cenário: Projeto de outro tenant pelo id
    Dado que estou autenticado como Tenant Admin de "Acme"
    Quando peço o projeto de "Globex" pelo id
    Então recebo 404 com code "NOT_FOUND"

  Cenário: Banco sem tenant definido
    Dado uma conexão com o papel "app_user" sem "app.tenant_id" definido
    Quando ela consulta a tabela "users"
    Então nenhuma linha é retornada

  Esquema do Cenário: RLS em todas as tabelas de negócio
    Dado uma conexão com o papel "app_user" e "app.tenant_id" de "Acme"
    Quando ela consulta a tabela "<tabela>"
    Então só linhas com o tenant_id de "Acme" são retornadas

    Exemplos:
      | tabela           |
      | users            |
      | roles            |
      | role_assignments |
      | invitations      |
      | projects         |
      | repositories     |
      | webhook_deliveries |
      | company_profiles |
      | project_profiles |
      | issue_templates  |
      | repository_profiles |
      | rules            |
      | rule_versions    |
      | consistency_findings |
      | ai_usage_records |
      | knowledge_documents |
      | knowledge_document_versions |
      | knowledge_chunks |
      | cli_tokens       |
      | issues           |
      | domain_events    |

  Cenário: Evento de auditoria é imutável
    Dado um evento gravado em "domain_events" de "Acme"
    Quando o papel "app_user" tenta alterá-lo ou apagá-lo
    Então o banco recusa a operação
