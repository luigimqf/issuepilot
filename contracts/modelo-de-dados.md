# Modelo de dados

> Fonte da verdade do banco. O schema real (migrações) é gerado a partir daqui.
> Nomes de entidades e campos vêm de `specs/glossario.md` (coluna "Código").

## Convenções (valem para todas as tabelas)

- Chave primária `id uuid` (v7, gerado pela aplicação), exceto onde indicado.
- `created_at` e `updated_at` em `timestamptz`, sempre UTC.
- **Toda tabela de negócio tem `tenant_id uuid NOT NULL` (FK `tenants.id`) e RLS habilitado e forçado:**
  ```sql
  ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
  ALTER TABLE <t> FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON <t>
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
  ```
  O `nullif` é obrigatório: depois de uma transação com `set_config` local, a mesma conexão devolve `''` (não NULL) e o cast puro quebraria a consulta.
- A aplicação conecta com o papel `app_user` (sem `BYPASSRLS`, não é dono das tabelas). O cliente de `packages/db` abre toda transação com `SELECT set_config('app.tenant_id', $1, true)`. Sem tenant definido, nenhuma linha é visível.
- O papel `platform_admin` só tem acesso a `tenants`.
- Migrações rodam com o papel `migrator` (dono das tabelas).
- Toda FK entre tabelas de negócio inclui `tenant_id` (FK composta `(tenant_id, id)`) para impedir referência cruzada entre tenants.
- Exclusão de tenant apaga todos os dados do tenant (LGPD), inclusive `domain_events`, por rotina dedicada com aprovação.

## Diagrama

```mermaid
erDiagram
    TENANT ||--o{ USER : "tem"
    TENANT ||--o{ ROLE : "tem"
    USER ||--o{ ROLE_ASSIGNMENT : "recebe"
    ROLE ||--o{ ROLE_ASSIGNMENT : "é atribuído"
    PROJECT ||--o{ ROLE_ASSIGNMENT : "restringe (opcional)"
    TENANT ||--o{ INVITATION : "envia"
    USER ||--o{ CLI_TOKEN : "possui"
    TENANT ||--|| COMPANY_PROFILE : "tem"
    TENANT ||--o{ PROJECT : "tem"
    PROJECT ||--|| PROJECT_PROFILE : "tem"
    PROJECT ||--o{ REPOSITORY : "tem"
    REPOSITORY ||--o| REPOSITORY_PROFILE : "pode sobrepor"
    TENANT ||--o{ INTEGRATION : "conecta"
    TENANT ||--o| TENANT_DATA_KEY : "cifra com"
    TENANT ||--o{ STATUS_MAPPING : "configura"
    TENANT ||--o{ ISSUE_TEMPLATE : "define"
    TENANT ||--o{ RULE : "define"
    RULE ||--|{ RULE_VERSION : "versiona"
    TENANT ||--o{ KNOWLEDGE_DOCUMENT : "tem"
    KNOWLEDGE_DOCUMENT ||--|{ KNOWLEDGE_DOCUMENT_VERSION : "versiona"
    KNOWLEDGE_DOCUMENT_VERSION ||--o{ KNOWLEDGE_CHUNK : "divide em"
    PROJECT ||--o{ ISSUE : "contém"
    ISSUE ||--o| SPEC : "tem"
    SPEC ||--|{ SPEC_VERSION : "versiona"
    SPEC ||--o{ PLAN_TASK : "planeja"
    ISSUE ||--o{ FEEDBACK : "recebe"
    FEEDBACK ||--o{ OVERRIDE : "pode pedir"
    ISSUE ||--o{ GATE_RUN : "passa por"
    ISSUE ||--o| PULL_REQUEST : "gera"
    TENANT ||--o{ DOMAIN_EVENT : "registra"
    TENANT ||--o{ WEBHOOK_DELIVERY : "recebe"
    FEEDBACK ||--o| SCOPE_CHANGE : "pode gerar"
    ISSUE ||--o{ AI_USAGE_RECORD : "consome"
    TENANT ||--o{ CONSISTENCY_FINDING : "tem"
```

## Enums (tipos Postgres)

| Enum | Valores |
|---|---|
| `role_key` | `tenant_admin`, `tech_lead`, `po`, `developer`, `auditor` |
| `scope_type` | `tenant`, `project`, `repository` (criado no banco na feature 005) |
| `issue_type` | `feature`, `bug`, `chore`, `spike` (criado no banco na feature 004) |
| `issue_state` | `needs_info`, `ready`, `spec_generating`, `spec_review`, `spec_approved`, `implementing`, `quality_check`, `impl_review`, `pr_draft`, `in_code_review`, `done`, `escalated` |
| `checkpoint` | `plan`, `implementation`, `pull_request` |
| `scope_change_status` | `pending`, `approved`, `rejected`, `resolved_in_tracker` |
| `ai_operation` | `rule_conflict_check`, `rule_suggestion`, `consistency_check`, `embedding` (criado no banco na feature 005) |
| `consistency_kind` | `rule_rule`, `claude_md_rule` (criado no banco na feature 005) |
| `integration_kind` | `issue_tracker`, `git` |
| `integration_provider` | `jira`, `github` |
| `integration_status` | `connected`, `error`, `disconnected` |
| `rule_category` | `compliance`, `security`, `architecture`, `code`, `business` (criado no banco na feature 005) |
| `rule_severity` | `blocker`, `warning`, `info` (criado no banco na feature 005) |
| `rule_status` | `suggested`, `active`, `rejected`, `archived` (criado no banco na feature 005) |
| `knowledge_doc_type` | `compliance`, `business_rules`, `architecture`, `code_guide`, `glossary`, `adr`, `api_docs` (criado no banco na feature 006) |
| `ingestion_status` | `pending`, `processing`, `indexed`, `failed` (criado no banco na feature 006) |
| `plan_task_status` | `pending`, `done`, `invalidated` |
| `feedback_source` | `developer`, `reviewer` |
| `feedback_outcome` | `accepted`, `rejected_conflict`, `scope_change`, `overridden` |
| `override_status` | `requested`, `approved`, `denied` |
| `gate_agent` | `test_runner`, `code_reviewer`, `security_auditor`, `acceptance_verifier` |
| `gate_result` | `passed`, `failed`, `error` |
| `pull_request_state` | `draft`, `ready_for_review`, `changes_requested`, `approved`, `merged`, `closed` |
| `actor_type` | `user`, `agent`, `system`, `webhook` |
| `claude_md_status` | `unknown`, `missing`, `invalid`, `valid` |

## Entidades

### Tenant (`tenants`)

Empresa cliente. Raiz do isolamento; **única tabela sem `tenant_id`**.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | gerado pelo sistema |
| name | text | sim | 2–120 caracteres |
| slug | text | sim | único; `^[a-z0-9-]{2,40}$` |
| workos_organization_id | text | sim | único |
| status | text | sim | `active` / `suspended`; padrão `active` |
| gate_iteration_limit | int | sim | padrão 3; 1–10 (D8) |
| scope_change_approver | text | sim | `po_only` (padrão) / `po_or_tech_lead` (D6) |
| onboarding_step | text | não | última etapa concluída do onboarding guiado: `company`, `integrations`, `users`, `rules_and_documents`, `first_project` ou `done` (`CHECK`); nulo = nenhuma |
| created_at | timestamptz | sim | UTC |
| updated_at | timestamptz | sim | UTC |

**Índices:** `slug` único; `workos_organization_id` único.
**Exclusão:** física, em cascata por rotina dedicada (LGPD), só com aprovação.
**Quem pode ler/escrever:** Platform Admin escreve; usuários do tenant leem o próprio (política `id = app.tenant_id`).
**Onboarding (feature 008):** enquanto `onboarding_step` não é `done`, quem tem `users.manage` vê o assistente na tela Início (ele não bloqueia as outras telas); cada etapa é gravada ao continuar ou pular (`PATCH /tenant`). Os tenants que existiam antes da feature 008 foram marcados `done` pela migração `0013`.

### User (`users`)

Pessoa com acesso a um tenant. Um mesmo e-mail em dois tenants = dois registros.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| workos_user_id | text | sim | único por tenant |
| email | citext | sim | único por tenant |
| name | text | sim | |
| issue_tracker_account_id | text | não | id da conta no Jira; vinculado pelo próprio usuário, com login na Atlassian (feature 016, ADR-0016), ou pelo e-mail. O vínculo por e-mail acontece na entrada de uma tarefa (feature 010): se a conta do responsável não está em nenhum usuário e o tracker expõe o e-mail, o usuário ativo com esse e-mail, sem conta vinculada e que não saiu do vínculo automático recebe o id. Desativar o usuário o apaga. Nunca sai pela API |
| issue_tracker_account_name | text | não | nome da conta no Jira, mostrado só ao próprio usuário; nulo em vínculo anterior à 016, até a próxima leitura do tracker |
| issue_tracker_auto_link_disabled_at | timestamptz | não | quando a pessoa desvinculou a própria conta: o vínculo por e-mail não vale para ela; volta a nulo ao vincular de novo |
| first_steps_dismissed_at | timestamptz | não | quando a pessoa dispensou os primeiros passos |
| first_steps_acknowledged | text[] | sim | passos informativos marcados como feitos; padrão `{}`. Desde a feature 015 aceita também `review_audit` |
| git_account_login | text | não | login no GitHub |
| status | text | sim | `active` / `deactivated` (desativar revoga os `cli_tokens` e solta a conta do Jira) |
| last_login_at | timestamptz | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, email)` único; `(tenant_id, workos_user_id)` único; `(tenant_id, issue_tracker_account_id) WHERE issue_tracker_account_id IS NOT NULL` único (`users_tracker_account_key`: uma conta pertence a no máximo um usuário do tenant).
**Exclusão:** lógica (`status = deactivated`); anonimização sob pedido LGPD (nome e e-mail substituídos; eventos mantêm o `id`).
**Quem pode ler/escrever:** todos do tenant leem nome/e-mail; `users.manage` escreve.

### Role (`roles`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| key | role_key | sim | único por tenant |
| name | text | sim | rótulo pt-BR |
| permissions | text[] | sim | lista de `Permission` (matriz do PRD §2) |
| is_system | boolean | sim | `true` para os 5 base (não editáveis no MVP) |
| created_at, updated_at | timestamptz | sim | UTC |

**Exclusão:** proibida para `is_system`.
**Seed:** os 5 papéis base criados com o tenant.

### RoleAssignment (`role_assignments`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| user_id | uuid | sim | FK `users` |
| role_id | uuid | sim | FK `roles` |
| project_id | uuid | não | FK `projects`; nulo = tenant inteiro |
| created_by | uuid | sim | FK `users`; na aceitação de convite, `invitations.invited_by` ou, se nulo, o próprio usuário |
| created_at | timestamptz | sim | UTC |

**Índices:** único `(tenant_id, user_id, role_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'))`.
**Exclusão:** física (gera evento `role.unassigned`).
**Regra:** o tenant precisa ter ao menos um `tenant_admin` sem `project_id`.

### Invitation (`invitations`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| email | citext | sim | |
| roles | jsonb | sim | `[{ roleKey, projectId? }]`, ao menos 1 |
| workos_invitation_id | text | não | |
| status | text | sim | `pending` / `accepted` / `revoked` / `expired` |
| invited_by | uuid | não | FK `users`; nulo = convite criado pelo Platform Admin (primeiro Tenant Admin do tenant) |
| expires_at | timestamptz | sim | criado com +7 dias |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, email)` único onde `status = 'pending'`.

### CliToken (`cli_tokens`)

Token opaco do plugin/MCP server (ADR-0005). Códigos de device flow são efêmeros e ficam no Redis (TTL 10 min), não no banco.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| user_id | uuid | sim | FK composta `(tenant_id, user_id)` → `users` |
| token_hash | bytea | sim | SHA-256 do token (`ipcli_` + 32 bytes aleatórios); único |
| label | text | sim | ex. hostname da máquina |
| plugin_version | text | não | |
| last_used_at | timestamptz | não | |
| expires_at | timestamptz | sim | criado com +90 dias (`CLI_TOKEN_TTL_DAYS`); renovado (+90 dias) no uso. A renovação (`last_used_at` e `expires_at`) é gravada no máximo uma vez por hora por token |
| revoked_at | timestamptz | não | |
| created_at | timestamptz | sim | UTC |

**Índices:** `token_hash` único; `(tenant_id, user_id)`.
**Exclusão:** nunca; revogar é preencher `revoked_at` (o papel da aplicação não tem `DELETE`). Token vencido fica na tabela.
**Quem pode ler/escrever:** o próprio usuário lista e revoga os seus; `users.manage` lista e revoga os de qualquer usuário do tenant. Desativar o usuário revoga todos na mesma transação.
**Regra:** a busca por `token_hash` ocorre antes de o tenant ser conhecido; é feita pela função `SECURITY DEFINER` `find_cli_token_by_hash`, que devolve só `(id, tenant_id, user_id, expires_at, revoked_at)`.
**Regra:** a tela de ativação lista as empresas do usuário antes de o tenant ser escolhido: a função `SECURITY DEFINER` `list_tenants_for_workos_user(workos_user_id)` devolve `(tenant_id, name, user_id)` dos tenants `active` em que há `User` `active` com aquele `workos_user_id`.

### CompanyProfile (`company_profiles`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK; único |
| company_description | text | não | até 5000 caracteres |
| domain_glossary | jsonb | sim | `[{ term, definition }]`; padrão `[]`; até 200 itens; termo de 1 a 120 e definição de 1 a 1000 caracteres |
| definition_of_ready | jsonb | sim | `[{ criterion }]` adicionais aos campos obrigatórios dos templates; padrão `[]`; até 50 itens de 1 a 300 caracteres |
| definition_of_done | jsonb | sim | `[{ criterion }]`; padrão `[]`; até 50 itens de 1 a 300 caracteres |
| pr_standard | text | não | padrão de título/descrição de PR; até 5000 caracteres |
| created_at, updated_at | timestamptz | sim | UTC |

**Criação:** a linha nasce no primeiro `PUT /company-profile` (não há seed); enquanto ela não existe, o `GET` devolve o perfil vazio. Cada `PUT` substitui o perfil inteiro e gera `company_profile.updated` (feature 004).
**Quem pode ler/escrever:** qualquer usuário do tenant lê; `company_profile.manage` (tenant inteiro) escreve.

### Project (`projects`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| name | text | sim | único por tenant (sensível a maiúsculas), contando os arquivados |
| issue_tracker_project_key | text | não | ex. `PAG` no Jira; único por tenant, contando os arquivados |
| archived_at | timestamptz | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**Exclusão:** lógica (`archived_at`); desarquivar limpa o campo. Arquivar não desvincula repositórios (feature 003).
**Webhook do Jira:** o filtro usa as chaves dos projetos não arquivados; criar, mudar a chave, arquivar ou desarquivar aciona a sincronização (feature 003).
**Quem pode ler/escrever:** quem tem atribuição no tenant ou no projeto lê; `projects.manage` escreve.

### ProjectProfile (`project_profiles`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| project_id | uuid | sim | FK; único |
| stack | text | não | descrição livre; vale para os repositórios sem perfil próprio (`repository_profiles`), assim como os quatro comandos |
| test_command | text | não | obrigatório para a saúde ficar ok |
| lint_command | text | não | idem |
| typecheck_command | text | não | |
| build_command | text | não | idem |
| branch_convention | text | não | ex. `feat/{issueKey}-{slug}` |
| commit_convention | text | não | ex. Conventional Commits |
| pr_convention | text | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**FK:** `(tenant_id, project_id)` → `projects`.
**Criação:** a linha nasce no primeiro `PUT /projects/{projectId}/profile`; enquanto ela não existe, o `GET` devolve todos os campos nulos. Cada `PUT` substitui o perfil inteiro e gera `project_profile.updated` (feature 004). Projeto arquivado é aceito.
**Quem pode ler/escrever:** quem enxerga o projeto lê; `projects.manage` (tenant inteiro ou no projeto) escreve.

### RepositoryProfile (`repository_profiles`)

Perfil técnico próprio de um repositório (feature 004): sobrepõe a stack e os comandos do perfil do projeto, por inteiro, para projetos com repositórios de stacks diferentes.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| repository_id | uuid | sim | FK; único |
| stack | text | não | descrição livre |
| test_command | text | não | |
| lint_command | text | não | |
| typecheck_command | text | não | |
| build_command | text | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**FK:** `(tenant_id, repository_id)` → `repositories`, com `ON DELETE CASCADE` (desvincular o repositório apaga o perfil próprio).
**Criação:** a linha nasce no primeiro `PUT /repositories/{repositoryId}/profile` e some no `DELETE`. Sem linha, o repositório usa a stack e os comandos do perfil do projeto.
**Regra:** o perfil efetivo do repositório é o próprio, por inteiro, ou o do projeto; não há herança campo a campo. As convenções de branch, commit e PR ficam só em `project_profiles`.
**Eventos:** `repository_profile.updated` e `repository_profile.removed`.
**Quem pode ler/escrever:** quem enxerga o projeto do repositório lê; `projects.manage` (tenant inteiro ou no projeto) escreve. Projeto arquivado é aceito.

### Repository (`repositories`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| project_id | uuid | sim | FK |
| provider | integration_provider | sim | `github` no MVP |
| external_id | text | sim | id do repositório no provedor |
| full_name | text | sim | ex. `acme/payments`; único por tenant |
| default_branch | text | sim | |
| claude_md_status | claude_md_status | sim | padrão `unknown` |
| claude_md_commit_sha | text | não | commit em que foi validado: o commit atual do branch padrão (vínculo e revalidação sob demanda) ou o `after` do push |
| claude_md_missing_sections | text[] | sim | padrão `{}`; seções obrigatórias faltando (D11), na ordem do template; vazio quando `missing`, `valid` ou `unknown` |
| claude_md_checked_at | timestamptz | não | revalidado por webhook de push no branch padrão e sob demanda |
| claude_md_content_sha256 | text | não | SHA-256 do conteúdo validado pelo servidor (feature 008); nulo quando `missing` ou `unknown`. Nunca o conteúdo |
| claude_md_consistency_sha256 | text | não | hash do conteúdo já comparado com todas as regras efetivas (feature 008); a checagem `CLAUDE.md` × regra do arquivo é pulada quando é igual a `claude_md_content_sha256`. Volta a nulo quando o arquivo some (os achados são resolvidos nessa hora; o mesmo conteúdo, se voltar, é comparado de novo) |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, provider, external_id)` único; `(tenant_id, full_name)` único.
**FK:** `(tenant_id, project_id)` → `projects`.
**Exclusão:** física (gera `repository.unlinked`). As regras ativas de escopo `repository` daquele repositório são arquivadas na mesma transação, com um `rule.archived` por regra (feature 005). Os documentos da base de conhecimento de escopo `repository` daquele repositório também são arquivados nessa transação, com um `knowledge.document_archived` por documento (feature 006). Os achados abertos `claude_md_rule` do repositório são resolvidos na mesma transação (feature 008).
**Quem pode ler/escrever:** quem enxerga o projeto lê; `projects.manage` (tenant inteiro ou no projeto) vincula e desvincula; quem enxerga o projeto pode pedir a revalidação do `CLAUDE.md`.
**Regra:** o push atualiza também `default_branch` e `full_name` (branch padrão trocado, repositório renomeado).

### Integration (`integrations`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| kind | integration_kind | sim | |
| provider | integration_provider | sim | |
| status | integration_status | sim | |
| external_account | text | sim | exibição. Jira: URL do site; GitHub: login da organização ou conta |
| external_account_id | text | sim | Jira: `cloudId` do site; GitHub: id da instalação (roteia o webhook, ADR-0008) |
| granted_scopes | text[] | sim | Jira: escopos OAuth; GitHub: permissões da instalação (`contents:write` etc.) |
| encrypted_credentials | bytea | não | AES-256-GCM com a chave de dados do tenant (`tenant_data_keys`); nunca sai da API. Jira: access e refresh token; GitHub: nulo (tokens de instalação são emitidos na hora com a chave do app) |
| webhook_external_ids | text[] | sim | padrão `[]`. Jira: ids devolvidos pelo registro do webhook; GitHub: vazio (webhook é do app) |
| webhook_expires_at | timestamptz | não | Jira: expiração do webhook (30 dias); o worker renova antes de vencer |
| webhook_jql | text | não | Jira: filtro registrado (`project IN (...)`); nulo = sem webhook (nenhum projeto mapeado) |
| last_tested_at | timestamptz | não | |
| last_test_error | text | não | mensagem sem dados sensíveis |
| connected_by | uuid | sim | FK `users`; quem conectou ou reconectou por último |
| connected_at | timestamptz | sim | UTC; última conexão ou reconexão (o `updated_at` muda a cada teste) |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, kind)` único (uma integração por tipo no MVP); `(provider, external_account_id)` único **entre tenants** onde `provider = 'github'` e `status <> 'disconnected'` (uma instalação roteia para um só tenant).
**Quem pode ler/escrever:** leitura (sem credenciais, `GET /integrations`): qualquer usuário do tenant (a tela de Mapeamento de status precisa saber se o Jira está conectado); conectar, testar e desconectar: `integrations.manage`. A API nunca devolve `encrypted_credentials`.
**Lookup sem tenant (ADR-0008):** o webhook do GitHub chega sem tenant; a função `SECURITY DEFINER` `integration_by_github_installation(installation_id)` devolve só `(tenant_id, integration_id)` de integração não desconectada, com policy própria (padrão de `security_definer_lookup`). Criada na feature 003 (recebimento do `push`).
**Renovação de webhooks sem tenant:** o worker acha as integrações do Jira a renovar com a função `SECURITY DEFINER` `jira_webhooks_due_for_refresh(before)`, que devolve só `(tenant_id, integration_id)` (feature 002).
**Webhook do Jira sem tenant (feature 009, ADR-0012):** a rota `POST /webhooks/jira` acha as integrações com a função `SECURITY DEFINER` `jira_integrations_by_webhook(cloud_id, webhook_ids)`, que devolve só `(tenant_id, integration_id)` das integrações Jira não desconectadas daquele site (`external_account_id`) com algum dos ids em `webhook_external_ids`.
**Reconciliação do webhook do Jira sem tenant:** o job diário `jira.webhooks.reconcile` acha as integrações com a função `SECURITY DEFINER` `jira_integrations_connected()`, que devolve só `(tenant_id, integration_id)` das integrações Jira `connected` (feature 003).

### TenantDataKey (`tenant_data_keys`)

Chave de dados por tenant para envelope encryption (Q13).

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| tenant_id | uuid | sim | PK e FK |
| encrypted_data_key | bytea | sim | chave AES-256 cifrada pela chave-mestra (KMS `GenerateDataKey`; local: `LOCAL_MASTER_KEY`) |
| master_key_ref | text | sim | ARN/alias da chave no KMS, ou `local` |
| created_at | timestamptz | sim | UTC |

**Regra:** criada na primeira credencial gravada do tenant; a chave em claro só existe em memória durante a operação. Rotação da chave-mestra não exige recriptografar credenciais (só a chave de dados).

### StatusMapping (`status_mappings`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| project_id | uuid | não | nulo = padrão do tenant; projeto sobrepõe |
| state | issue_state | sim | |
| external_status | text | não | id do status no issue tracker; nulo = só labels |
| external_status_name | text | não | nome do status no momento do save (exibição; o nome pode mudar no Jira) |
| labels | text[] | sim | padrão `[]` |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** único `(tenant_id, coalesce(project_id, uuid_nil), state)`.
**Regra:** `external_status` ou ao menos uma label (até 20 labels de até 100 caracteres). O padrão do tenant tem sempre os 12 estados (seed na criação do tenant; o `PUT` do escopo do tenant exige os 12); o projeto guarda só os estados que sobrepõe.

### IssueTemplate (`issue_templates`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| project_id | uuid | não | nulo = padrão do tenant; o projeto sobrepõe; não muda depois de criado |
| issue_type | issue_type | sim | não muda depois de criado |
| fields | jsonb | sim | `[{ key, label, required, help?, example? }]`, de 1 a 50 |
| version | int | sim | começa em 1; sobe quando os campos mudam (salvar sem alteração não conta) |
| created_by | uuid | sim | FK `users` |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** único `(tenant_id, coalesce(project_id, uuid_nil), issue_type)` (um template por tipo e escopo).
**FK:** `(tenant_id, project_id)` → `projects`; `(tenant_id, created_by)` → `users`.
**Regra:** dentro do template, `key` é única e `label` é único sem diferenciar maiúsculas e sem os espaços das pontas (o rótulo vira o título `## <rótulo>` da seção na descrição da tarefa).
**Exclusão:** física (gera `issue_template.deleted`). Remover o padrão do tenant não remove as sobreposições dos projetos.
**Quem pode ler/escrever:** qualquer usuário do tenant lê o padrão do tenant; quem enxerga o projeto lê as sobreposições; `issue_templates.manage` escreve no escopo do template (tenant inteiro para o padrão; tenant inteiro ou o próprio projeto para a sobreposição). Projeto arquivado é aceito.

### Rule (`rules`) e RuleVersion (`rule_versions`)

`rules` guarda o estado atual; `rule_versions` guarda retratos imutáveis citados por spec, feedback e auditoria.

`rules`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| scope_type | scope_type | sim | |
| scope_id | uuid | não | `projects.id` ou `repositories.id`; nulo se, e só se, `scope_type = 'tenant'` (`CHECK`). Sem FK (ver abaixo) |
| status | rule_status | sim | |
| current_version | int | sim | começa em 1; sobe no próprio `UPDATE` que precede a inserção da versão |
| consistency_checked_version | int | não | última versão conferida pelo job de consistência; nulo enquanto nenhuma foi |
| consistency_failures | int | sim | tentativas da versão atual em que a resposta do modelo veio inutilizável (recusa, corte, formato); começa em 0 e volta a 0 com versão nova, aprovação ou checagem concluída (migração `0008`) |
| source_document_version_id | uuid | não | quando sugerida pela IA. FK composta `(tenant_id, source_document_version_id)` → `knowledge_document_versions` (feature 006; criada como `NOT VALID`: vale para toda linha nova) |
| approved_by | uuid | não | FK `(tenant_id, approved_by)` → `users`; preenchido na aprovação de regra sugerida |
| approved_at | timestamptz | não | |
| created_at, updated_at | timestamptz | sim | UTC |

`rule_versions` (somente inserção):

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| rule_id | uuid | sim | FK `(tenant_id, rule_id)` → `rules` |
| version | int | sim | único por `(tenant_id, rule_id)` |
| title | text | sim | 3–200 caracteres |
| description | text | sim | |
| category | rule_category | sim | |
| severity | rule_severity | sim | |
| created_by | uuid | não | FK `(tenant_id, created_by)` → `users`; nulo se sugerida pela IA ou gravada pelo sistema (seed) |
| created_at | timestamptz | sim | UTC |

**Escopo sem FK:** `rules.scope_id` não tem FK, porque o repositório é apagado no desvínculo e a regra (com as versões citadas por spec e auditoria) fica. A existência do projeto ou do repositório é conferida no service, dentro de `withTenant` (o RLS impede apontar para outro tenant). O escopo não muda depois de criada a regra.
**Edição:** só regra `active` é editada; mudança em título, descrição, categoria ou severidade cria a versão seguinte (`rule.version_created`); salvar sem mudança não cria versão.
**Ciclo:** `suggested → active | rejected`, `active → archived`; aprovar, recusar e arquivar não criam versão (`rule.approved`, `rule.rejected`, `rule.archived`).
**Índices:** `rules (tenant_id, status)`; `rules (tenant_id, scope_type, scope_id)`.
**Somente inserção:** `REVOKE UPDATE, DELETE ON rule_versions FROM app_user`; trigger que rejeita `UPDATE`/`DELETE`.
**Exclusão:** regra é arquivada (`archived`); versões nunca são apagadas. Desvincular um repositório arquiva as regras ativas de escopo `repository` dele e recusa as sugeridas desse escopo (`rule.rejected`, `reason: repository_unlinked`), na mesma transação e com a linha do repositório travada (`FOR UPDATE`); a regra mantém o `scope_id` do repositório apagado. Criar ou aprovar regra de repositório trava a linha do repositório (`FOR SHARE`) antes de gravar: não sobra regra ativa nem sugerida de repositório apagado. Regra de projeto arquivado continua valendo para os repositórios dele.
**Quem pode ler/escrever:** qualquer usuário do tenant lê as regras de escopo `tenant`; quem enxerga o projeto lê as regras dele e as dos repositórios dele. `rules.manage` no tenant inteiro escreve em qualquer regra; restrito a um projeto, só nas regras desse projeto e dos repositórios dele. Projeto arquivado é aceito.

### KnowledgeDocument (`knowledge_documents`), KnowledgeDocumentVersion (`knowledge_document_versions`) e KnowledgeChunk (`knowledge_chunks`)

As três tabelas nascem na feature 006.

`knowledge_documents`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| title | text | sim | aparado; padrão: nome do arquivo da versão 1 |
| doc_type | knowledge_doc_type | sim | |
| scope_type | scope_type | sim | |
| scope_id | uuid | não | `projects.id` ou `repositories.id`; nulo se, e só se, `scope_type = 'tenant'` (`CHECK`). Sem FK, como em `rules` |
| current_version | int | sim | última versão enviada; sobe no próprio `UPDATE` que abre a versão nova |
| indexed_version | int | não | versão `indexed` mais recente: é a que a busca usa. Nulo enquanto nenhuma foi indexada |
| archived_at | timestamptz | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, scope_type, scope_id)`.
**Exclusão:** documento é arquivado (`archived_at`), nunca apagado, e não há desarquivar. Arquivar tira o documento da lista e da busca e recusa as regras sugeridas pendentes que vieram dele (`rule.rejected`, `reason: document_archived`). Desvincular um repositório arquiva os documentos de escopo `repository` dele na mesma transação (`knowledge.document_archived`, `reason: repository_unlinked`); o documento mantém o `scope_id` do repositório apagado. Documento de projeto arquivado continua na busca dos repositórios dele.
**Quem pode ler/escrever:** qualquer usuário do tenant lê os documentos de escopo `tenant`; quem enxerga o projeto lê os documentos dele e os dos repositórios dele. `knowledge.upload` no tenant inteiro envia, versiona e arquiva qualquer documento; restrito a um projeto, só os desse projeto e dos repositórios dele.

`knowledge_document_versions`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| document_id | uuid | sim | FK composta `(tenant_id, document_id)` |
| version | int | sim | único `(tenant_id, document_id, version)` |
| storage_key | text | sim | `tenants/{tenantId}/knowledge/{documentId}/{version}` |
| file_name | text | sim | nome original do arquivo enviado |
| mime_type | text | sim | `application/pdf` ou `text/markdown` no MVP; pode mudar de uma versão para a outra |
| size_bytes | bigint | sim | ≤ 20 MB (20 971 520) |
| sha256 | text | sim | |
| ingestion_status | ingestion_status | sim | `pending → processing → indexed \| failed` |
| ingestion_error | text | não | motivo exibido quando `failed` |
| ingestion_attempts | int | sim | quantas vezes o worker assumiu a versão; começa em 0. Acima de 5, a versão fica `failed` com o texto genérico em vez de ser processada de novo (migração `0011`) |
| rules_suggested_at | timestamptz | não | quando o job de sugestão de regras terminou para a versão, com ou sem regras; nulo enquanto não rodou. A varredura do worker (`knowledge_versions_to_sweep`, migração `0010`) reenfileira a sugestão de versão indexada há mais de 15 minutos com este campo nulo, e a ingestão de versão parada só de documento não arquivado |
| uploaded_by | uuid | sim | FK composta `(tenant_id, uploaded_by)` → `users` |
| created_at, updated_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, document_id)`.

`knowledge_chunks`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| document_version_id | uuid | sim | FK composta `(tenant_id, document_version_id)` |
| ordinal | int | sim | único `(tenant_id, document_version_id, ordinal)` |
| heading | text | não | título da seção de onde o trecho veio |
| content | text | sim | gravado já sem segredos: o que a varredura encontra vira um marcador antes do embedding |
| embedding | vector(1024) | sim | Voyage AI `voyage-3.5` |
| scope_type | scope_type | sim | copiado do documento (filtro) |
| scope_id | uuid | não | idem |
| doc_type | knowledge_doc_type | sim | idem |
| created_at | timestamptz | sim | UTC |

**Índices:** HNSW em `embedding` (`vector_cosine_ops`); `(tenant_id, scope_type, scope_id)`.
**Regra:** a busca usa só os trechos da versão `indexed` mais recente (`knowledge_documents.indexed_version`) de documentos não arquivados, e sempre filtra por tenant (RLS) e escopo aplicável ao repositório/projeto. A versão anterior continua respondendo até a nova ficar `indexed`, e também se a nova falhar.
**Trechos de versões anteriores:** ao indexar uma versão, os trechos das versões anteriores do documento são apagados na mesma transação. O arquivo continua no storage e a linha da versão, no histórico.

### Issue (`issues`)

Espelho de uma tarefa do issue tracker com o estado interno da pipeline. A tabela nasce na feature 009 (migração `0014_issues`); a importação das tarefas chega na 010 (migração `0016_issue_intake`).

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| project_id | uuid | sim | FK |
| external_provider | integration_provider | sim | `jira` |
| external_id | text | sim | |
| external_key | text | sim | ex. `PAG-42`; usado nos comandos `--id` |
| external_url | text | sim | |
| title | text | sim | |
| issue_type | issue_type | sim | |
| priority | text | não | valor do tracker |
| assignee_user_id | uuid | não | FK `users` |
| state | issue_state | sim | |
| state_changed_at | timestamptz | sim | |
| dor_missing_fields | text[] | sim | padrão `[]`; rótulos dos campos obrigatórios do template que faltam na descrição |
| dor_result | text | não | resultado da última validação da DoR: `passed` / `missing_fields` / `no_template` (check); nulo em tarefa gravada antes da 010 |
| previous_state | issue_state | não | estado antes de `spec_generating` (para o timeout de 2 h); gravado ao entrar em `spec_generating`. Nulo no timeout = volta para `ready` |
| external_updated_at | timestamptz | não | última edição do conteúdo da tarefa no Jira: o campo `updated` lido na entrada, gravado só quando `external_content_sha256` muda (troca de status, labels, responsável e comentários também mudam o `updated` do Jira, e não contam); a 011 compara com a versão da spec para `externallyUpdatedSinceSpec` |
| external_content_sha256 | text | não | SHA-256 do conteúdo da tarefa que a spec lê (título, descrição, tipo e prioridade do tracker), gravado pela entrada; nulo em tarefa gravada antes da correção da 011 (a primeira entrada grava o hash e a data do tracker) |
| external_assignee_id | text | não | conta do responsável no tracker, na última leitura (feature 016). Sem usuário vinculado a ela e igual à da leitura anterior, `assignee_user_id` fica como está: desvincular não tira o responsável. Nunca sai pela API |
| branch_name | text | não | branch dedicada da tarefa; gravada na ida a `implementing` (feature 013) e não muda depois |
| gate_iteration | int | sim | padrão 0; número da última iteração de gates aberta: sobe em `implementing → quality_check`. Zera ao entrar em `implementing` vindo de checkpoint (`spec_approved`, `impl_review` ou `in_code_review`) ou de `escalated`. Em `implementing`, a iteração em curso é a próxima |
| gate_cycle | int | sim | padrão 0; sobe a cada zeragem de `gate_iteration` (migração `0021_gates`). Separa as execuções de cada contagem |
| impl_approved_gate_cycle | int | não | ciclo de gates em que o checkpoint 2 foi aprovado (feature 014, migração `0022_pull_requests`). A aprovação vale enquanto for igual a `gate_cycle`: toda volta a `implementing` vinda de checkpoint abre um ciclo novo e a invalida |
| external_sync_status | text | sim | `synced` / `pending` / `failed` (check); padrão `pending`. Toda transição volta a `pending` |
| external_sync_error | text | não | código da última falha de sincronização: `status_not_found` (o status mapeado não existe mais no projeto do tracker), `transition_unavailable` (o workflow não tem caminho), `not_found`, `forbidden`, `revoked`, `disconnected`, `unavailable`; nulo em `synced` e `pending` |
| external_sync_requested_at | timestamptz | sim | quando a sincronização foi pedida pela última vez (transição, divergência vista no webhook, mapeamento salvo); padrão `now()`. É o que a varredura compara |
| last_synced_at | timestamptz | não | |
| created_at, updated_at | timestamptz | sim | UTC; `updated_at` também muda quando a entrada atualiza o espelho (título, tipo, prioridade, responsável, DoR) |

**Índices:** `(tenant_id, external_provider, external_id)` único; `(tenant_id, external_key)` único; `(tenant_id, assignee_user_id, state)`; `(state, state_changed_at)` para o job de timeout; `(tenant_id, project_id) WHERE external_sync_status = 'failed'` (saúde da configuração e reenfileiramento ao salvar o mapeamento).
**Entrada (feature 010):** só tarefas com a label `issue-pilot` em projeto com `issue_tracker_project_key` mapeado e de tipo conhecido. O tipo do tracker vira `issue_type` por uma tabela fixa de nomes, sem diferenciar maiúsculas nem acentos (Story, História, Feature, Funcionalidade → `feature`; Bug, Defeito → `bug`; Task, Tarefa, Chore → `chore`; Spike → `spike`); tipo fora da tabela não vira linha (evento `issue.intake_skipped` e um comentário no tracker, uma vez). A tarefa nasce em `ready` ou `needs_info`, conforme a Definition of Ready (seções obrigatórias do template efetivo do tipo; sem template, `needs_info` com `dor_result = no_template`). A entrada roda no worker (ADR-0013): jobs `issue.intake` (uma tarefa) e `issues.intake.assigned` (as do usuário, pedido pelo `GET /issues?assignee=me`), e o `webhook.process` para tarefa criada ou editada. Em `needs_info`/`ready` a tarefa é revalidada a cada edição; nos outros estados, só o espelho e `external_updated_at` mudam. Trocar o tipo no tracker por um fora da tabela mantém o tipo gravado.
**Exclusão:** proibida (histórico de auditoria).
**Regra:** `state` só muda pela máquina de estados de `packages/domain`, na mesma transação do `DomainEvent`.
**Exclusão no banco:** o `app_user` não tem `DELETE` na tabela.
**Sincronização (feature 009):** depois do commit da transição, o job `issue.sync` (fila `workflow`) deixa o tracker igual ao mapeamento efetivo do estado atual: aplica o status mapeado (se houver) e as labels (tira as labels de todos os estados do mapeamento efetivo, põe as do estado atual e mantém as demais). 8 tentativas, espera exponencial de 1 min até 1 h; na última, `failed` com `external_sync_error`. Credencial revogada ou integração desconectada: `failed` na hora. O job só marca `synced` (ou `failed`) se o estado não mudou durante a execução; se mudou, aplica de novo com o estado novo. Uma transição recomeça o job que espera a próxima tentativa (roda na hora, com as 8 tentativas); a varredura não recomeça. Quando o job termina, o worker relê a tarefa e, se ela voltou a `pending` enquanto ele rodava, enfileira a sincronização de novo.
**Jobs sem tenant (feature 009):** o worker acha as tarefas com as funções `SECURITY DEFINER` `issues_spec_generating_timed_out(before)` (em `spec_generating` desde antes de `before`; timeout de 2 h, a cada 10 minutos) e `issues_pending_sync(before)` (`pending` com `external_sync_requested_at` anterior a `before`; varredura a cada 10 minutos, para o job que não entrou na fila; até a 010 comparava `updated_at`, que agora muda com as edições vindas do tracker). As duas devolvem só `(tenant_id, issue_id)`, com policy própria (padrão de `security_definer_lookup`).

### Spec (`specs`), SpecVersion (`spec_versions`) e PlanTask (`plan_tasks`)

As três tabelas nascem na feature 011 (migração `0017_specs`).

`specs`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | sim | FK; único |
| current_version | int | sim | |
| approved_version | int | não | versão aprovada no CP1 |
| created_at, updated_at | timestamptz | sim | UTC |

**Único:** `(tenant_id, issue_id)`. **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela.

`spec_versions` (somente inserção):

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| spec_id | uuid | sim | FK |
| version | int | sim | único por spec |
| repository_id | uuid | sim | repositório para o qual a versão foi escrita (o local do dev). Sem FK: o repositório é apagado no desvínculo |
| content_md | text | sim | `spec.md` |
| plan_json | jsonb | sim | `plan.json`: o que o agente mandou, com `issueKey`, `specVersion` e `tasks` (o plano resultante, com o status de cada tarefa) gravados pelo servidor |
| content_sha256 | text | sim | detecção de divergência com os arquivos locais (ADR-0003): SHA-256 do `content_md` com CRLF normalizado, um byte nulo de separação e o `plan_json` canônico; calculado pelo servidor |
| acceptance_criteria | jsonb | sim | `[{ code: "AC-1", text }]` |
| sources | jsonb | sim | `{ ruleVersionIds[], documentVersionIds[], claudeMdCommitSha }` |
| created_from_feedback_id | uuid | não | FK composta `(tenant_id, created_from_feedback_id)` → `feedbacks` (migração `0019_feedback`, feature 012). Único parcial `(tenant_id, created_from_feedback_id) WHERE created_from_feedback_id IS NOT NULL`: um feedback gera no máximo uma versão |
| created_by | uuid | sim | FK `users` (dev que rodou o comando) |
| created_at | timestamptz | sim | UTC |

**Único:** `(tenant_id, spec_id, version)`. **Somente inserção:** `REVOKE UPDATE, DELETE ON spec_versions FROM app_user`; trigger `reject_append_only_change`.

`plan_tasks`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| spec_id | uuid | sim | FK |
| code | text | sim | `T-n`; único por spec; nunca reaproveitado |
| description | text | sim | |
| covers_acceptance_criteria | text[] | sim | ex. `{AC-1,AC-3}` |
| expected_tests | text | não | |
| status | plan_task_status | sim | |
| introduced_in_version | int | sim | |
| invalidated_in_version | int | não | |
| completed_at | timestamptz | não | |
| completed_commit_sha | text | não | |
| reverted_at | timestamptz | não | reversão registrada pela execução seguinte (feature 013, migração `0021_gates`); só em tarefa `invalidated` que tem `completed_at` |
| reverted_commit_sha | text | não | nulo ou preenchido junto com `reverted_at` (check) |
| created_at, updated_at | timestamptz | sim | UTC |

**Único:** `(tenant_id, spec_id, code)`. **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela (tarefa invalidada continua na spec).
**Gravação (feature 011):** `POST /issues/{issueKey}/spec/versions` grava, numa transação com a linha da tarefa travada, a versão, as tarefas novas (`pending`, com `introduced_in_version`) e as invalidações (`invalidated`, com `invalidated_in_version`), sobe `specs.current_version` e faz a transição `spec_generating → spec_review`. A execução (feature 013) trata as `pending` e as `invalidated` com `completed_at` e sem `reverted_at`. O servidor confere antes o conteúdo (seções, ACs, códigos, cobertura) e a validação de conflito com as regras (worker, ADR-0014).

### Feedback (`feedbacks`) e Override (`overrides`)

As duas tabelas e `scope_changes` nascem na feature 012 (migração `0019_feedback`), com os enums `feedback_source`, `feedback_outcome`, `override_status` e `scope_change_status`.

`feedbacks`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | sim | FK |
| repository_id | uuid | sim | repositório local do dev no envio (as regras e os trechos julgados são os que valem para ele). Sem FK: o repositório é apagado no desvínculo |
| checkpoint | checkpoint | sim | `plan` ou `implementation` (dev); `pull_request` (revisor, D10) |
| source | feedback_source | sim | |
| author_user_id | uuid | não | nulo se veio do revisor via webhook |
| reviewer_login | text | não | login do revisor no GitHub (origem `reviewer`) |
| body | text | sim | 1–10 000 caracteres |
| outcome | feedback_outcome | sim | |
| conflicts | jsonb | sim | padrão `[]`; cada item é `{ source: "rule", ruleVersionId, severity, explanation }` ou `{ source: "document", documentId, documentVersionId, severity: "blocker", explanation }` (título e versão são lidos na consulta) |
| scope_verdict | jsonb | não | `{ affectedAcceptanceCriteria[], explanation }` quando a validação viu mudança de escopo num feedback recusado por conflito; usado se o override for aprovado |
| warning_justification | text | não | `--justify` (Q5) |
| resulting_spec_version | int | não | versão que aplicou o feedback, gravada pelo `saveSpecVersion` na mesma transação |
| external_comment_id | text | não | comentário criado no tracker, gravado pelo worker depois de publicar |
| external_review_id | text | não | origem `reviewer` (feature 014): id da revisão no GitHub |
| external_review_url | text | não | origem `reviewer`: link da revisão |
| created_at | timestamptz | sim | UTC |

**Feedback do revisor (feature 014, D10):** gravado pelo worker quando chega uma revisão com mudanças pedidas e a tarefa está em `in_code_review`. `source = reviewer`, `checkpoint = pull_request`, `author_user_id` nulo, `repository_id` = o do PR, `body` = o corpo da revisão e os comentários dela (cada um com `arquivo:linha`), depois da varredura de segredos e cortado em 10 000 caracteres. Resultado: conflito com regra `blocker` ou com trecho da base → `rejected_conflict`; senão mudança de escopo → `scope_change` (sem linha em `scope_changes`); senão `accepted`. Regra `warning` não barra, e não há override. A tarefa continua em `in_code_review`: quem a leva a `implementing` é o dev (`transitionIssue`, pelo `/issue-pilot:dev`). O aceito fica liberado enquanto a tarefa está em `in_code_review` ou em `implementing` e é aplicado pelo `saveSpecVersion` do dev, só em `implementing`, sem transição. Enquanto um aceito espera a versão, outra revisão com mudanças pedidas não vira feedback (fica pendente no PR).
**Único:** `(tenant_id, issue_id, external_review_id)` onde `external_review_id` não é nulo: a mesma revisão nunca vira dois feedbacks.
**Índices:** `(tenant_id, issue_id, created_at)`. **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela. Depois de gravado, só mudam `outcome` (`rejected_conflict → overridden`), `resulting_spec_version` e `external_comment_id`.
**Resultado (feature 012):** conflito (regra `blocker`, documento, ou regra `warning` sem justificativa) → `rejected_conflict`; senão mudança de escopo → `scope_change`; senão `accepted`. Um feedback está liberado para virar versão quando é `accepted`, `overridden` ou `scope_change` com a mudança `approved`, e só enquanto a tarefa está no checkpoint dele (ou em `ready`/`spec_generating`, na mudança aprovada) (ADR-0015).

`overrides`:

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| feedback_id | uuid | sim | FK |
| rule_version_id | uuid | não | FK `rule_versions`; preenchido no conflito com regra |
| document_version_id | uuid | não | FK `knowledge_document_versions`; preenchido no conflito com trecho da base. Check: exatamente um entre `rule_version_id` e `document_version_id` |
| explanation | text | sim | explicação do conflito (da validação no servidor), para a tela |
| requested_by | uuid | sim | FK `users` |
| justification | text | sim | |
| status | override_status | sim | |
| decided_by | uuid | não | FK `users`; precisa ter `overrides.approve` |
| decided_at | timestamptz | não | |
| decision_note | text | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**Únicos:** `(tenant_id, feedback_id, rule_version_id)` e `(tenant_id, feedback_id, document_version_id)`. **Índices:** `(tenant_id, status)`. **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela.
**Regra:** quem pede não pode decidir o próprio override. Um pedido por conflito bloqueante do feedback, todos com a mesma justificativa; o feedback só vira `overridden` com todos `approved`; um `denied` fecha os outros pedidos pendentes do mesmo feedback como `denied`. Aprovar exige a tarefa no estado do checkpoint do feedback.

### GateRun (`gate_runs`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | sim | FK |
| spec_version | int | sim | |
| cycle | int | sim | `issues.gate_cycle` na hora da gravação |
| iteration | int | sim | a partir de 1, dentro do ciclo |
| agent | gate_agent | sim | |
| result | gate_result | sim | |
| blocking | boolean | sim | |
| summary | text | sim | |
| findings | jsonb | sim | `[{ severity, message, file?, line?, acceptanceCriterion?, evidence? }]` (`GateFinding` do contrato). Só referência (`arquivo:linha`, nome do teste), nunca código; segredos redigidos antes de gravar |
| commit_sha | text | sim | commit avaliado |
| started_at | timestamptz | sim | UTC |
| finished_at | timestamptz | sim | UTC |
| created_at | timestamptz | sim | UTC; a ordem das execuções |

A tabela nasce na feature 013 (migração `0021_gates`), com os enums `gate_agent` e `gate_result`.

**Único:** `(tenant_id, issue_id, cycle, iteration, agent, commit_sha)`, que também serve à leitura por ciclo e iteração.
**Somente inserção:** `REVOKE UPDATE, DELETE ON gate_runs FROM app_user`; trigger `reject_append_only_change`.
**Decisão (ADR-0017):** com os quatro gates do mesmo commit (o do resultado mais recente) na iteração atual, na transação que grava o último e com a linha da tarefa travada: algum `error` → `escalated`; todos `passed` → `impl_review`; alguma falha → `implementing` ou, com a iteração no limite do tenant, `escalated`.

### PullRequest (`pull_requests`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | sim | FK; único |
| repository_id | uuid | sim | repositório da spec na abertura. Sem FK |
| external_id | text | sim | |
| number | int | sim | |
| url | text | sim | |
| head_branch | text | sim | |
| base_branch | text | sim | |
| state | pull_request_state | sim | |
| pending_review_login | text | não | revisor de uma revisão com mudanças pedidas que não virou feedback (tarefa fora de `in_code_review`, outro pedido do revisor ainda pendente de aplicação, ou validação indisponível em todas as tentativas) |
| pending_review_url | text | não | link dessa revisão; nulo ou preenchido junto com `pending_review_login` (check) |
| created_at, updated_at | timestamptz | sim | UTC |

A tabela nasce na feature 014 (migração `0022_pull_requests`), com o enum `pull_request_state`.

**Únicos:** `(tenant_id, issue_id)` (um PR por tarefa) e `(tenant_id, repository_id, number)` (é por ele que o webhook acha o PR). **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela. `repository_id` não tem FK: o repositório é apagado no desvínculo.
**Abertura (feature 014):** `POST /issues/{issueKey}/pull-request`, com a tarefa em `impl_review`, o checkpoint 2 aprovado no ciclo atual e o head da branch no GitHub igual ao commit dos `gate_runs` aprovados. Na mesma transação: a linha (`draft`), o evento e `impl_review → pr_draft`. PR aberto é reaproveitado (volta a `draft`); PR `closed` é substituído na mesma linha pelo PR novo (número, endereço e id externo novos). A volta a `pr_draft` limpa `pending_review_*`.
**Estados:** `draft` → `ready_for_review` (checkpoint 3) → `approved` ou `changes_requested` (revisão) → `merged` ou `closed` (webhook); `reopened` volta a `draft` ou `ready_for_review`, conforme o PR no GitHub. Título e descrição não são gravados.

### DomainEvent (`domain_events`)

Log imutável de tudo o que acontece. Alimenta a auditoria e o analytics futuro.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | bigint | sim | identity (ordem total por tenant via `occurred_at, id`) |
| tenant_id | uuid | sim | FK |
| project_id | uuid | não | |
| team_id | uuid | não | reservado (Q8) |
| issue_id | uuid | não | |
| actor_type | actor_type | sim | |
| actor_id | text | não | `users.id`, nome do agente ou do provedor |
| on_behalf_of_user_id | uuid | não | quando `actor_type = agent`: dev que executou (header `X-Issue-Pilot-Agent`) |
| event_type | text | sim | um dos tipos do catálogo (`DOMAIN_EVENT_TYPES` em `packages/domain`, espelhado em `packages/contracts` com o rótulo de cada um; feature 015, ADR-0019). Da feature 001 e da 002: `tenant.created` e `tenant.status_changed` (ator `system`, `platform_admin`), `invitation.created`, `invitation.revoked`, `invitation.accepted`, `role.unassigned`, `user.deactivated`, `user.reactivated`, `integration.disconnected`, `integration.status_changed` e `status_mapping.updated` (com `project_id` quando o mapeamento é de um projeto). Os eventos `project.*`, `repository.linked`, `repository.unlinked` e `repository.claude_md_checked` gravam `project_id` desde a feature 015; nas linhas anteriores o projeto está só em `payload.projectId`. Os demais: `issue.transitioned`, `spec.version_created`, `checkpoint.approved`, `feedback.submitted`, `gate.recorded`, `override.requested`, `override.decided`, `scope_change.decided`, `tenant.settings_updated`, `rule.version_created` (com `rule_version_ids` e, em regra de projeto ou repositório, `project_id`), `rule.approved`, `rule.rejected`, `rule.archived`, `role.assigned`, `integration.connected`, `cli_token.issued` (payload: id do token e `userId` do dono), `cli_token.revoked` (payload: id do token, `userId` do dono e `reason`: `self`, `admin` ou `user_deactivated`; um evento por token; nunca o rótulo da máquina nem o token), `project.created`, `project.updated`, `project.archived`, `project.unarchived`, `repository.linked`, `repository.unlinked`, `repository.claude_md_checked` (só quando status ou seções faltando mudam), `company_profile.updated`, `project_profile.updated`, `repository_profile.updated`, `repository_profile.removed`, `issue_template.created`, `issue_template.updated`, `issue_template.deleted`, `knowledge.document_uploaded` (versão 1 e novas versões), `knowledge.document_indexed`, `knowledge.document_ingestion_failed`, `knowledge.document_archived`, `issue.external_synced` (payload: estado, id do status aplicado ou nulo e labels aplicadas; ator `system`), `issue.external_sync_failed` (payload: estado e código do erro), `issue.external_change_detected` (ator `webhook`; payload: o que divergiu, `status` e/ou `labels`), `issue.comment_requested` (payload: id do comentário e tamanho; nunca o texto; com `reason: dor` e ator `system` quando o pedido é da Definition of Ready, feature 010), `issue.comment_posted`, `issue.comment_failed`, `issue.imported` (feature 010; ator `webhook` ou `system`; payload: tipo, estado inicial e `trigger`), `issue.dor_validated` (payload: `result`, `missingFields` com os rótulos do template, `templateId`, `templateVersion` e `trigger`: `webhook`, `list` ou `api`; gravado na entrada e quando o resultado ou a lista de campos muda), `issue.opt_in_label_removed` (ator `webhook`; payload: `state` e `deliveryId`, uma vez por entrega do webhook; a tarefa continua na pipeline), `issue.intake_skipped` (sem `issue_id`; payload: id e chave externos e `reason: unmapped_type`; nunca o nome do tipo nem o conteúdo), `user.issue_tracker_account_linked` (ator `user` no vínculo feito em Minha conta, `system` no vínculo por e-mail; payload: `userId` e `provider`) e `user.issue_tracker_account_unlinked` (payload: `userId`, `provider` e `reason`: `self`, `replaced` ou `user_deactivated`); nunca a conta nem o nome. `user.issue_tracker_account_updated` (o Admin informava a conta) só existe no histórico anterior à 016. `issue.transitioned` leva `from_state`/`to_state` e, no payload, `trigger` (`api`, `timeout`, `dor`, `spec_saved` ou `checkpoint`) e `reason` quando informado; o do `save_spec` (`spec_generating → spec_review`) tem ator `agent` (`spec-writer`) em nome do dev. `spec.version_created` (feature 011; ator `agent` `spec-writer` em nome do dev) leva `spec_version`, as `rule_version_ids` das fontes e, no payload, `repositoryId`, `baseVersion`, `tasksAdded`, `tasksInvalidated`, `warningRuleVersionIds` (regras `warning` apontadas pela validação) e, desde a 012, `feedbackId` e `overriddenRuleVersionIds` (regras com override aprovado, desconsideradas na validação); nunca o conteúdo da spec. Eventos da feature 012: `feedback.submitted` (ator `user`; payload: `feedbackId`, `checkpoint`, `outcome`, `ruleVersionIds`, `documentVersionIds`, `affectedAcceptanceCriteria` e `warningJustification`; nunca o texto do feedback), `override.requested` e `override.decided` (payload: `overrideId`, `feedbackId`, `ruleVersionId` ou `documentVersionId`, `justification`, `requestedBy` e, na decisão, `decision`, `decidedBy` e `hasNote`; o fechamento automático dos outros pedidos tem ator `system` e `reason: sibling_denied`), `scope_change.decided` (payload: `scopeChangeId`, `feedbackId`, `status` (`approved`, `rejected` ou `resolved_in_tracker`, este com ator `system`) e `hasNote`). O `issue.transitioned` ganha os `trigger` `feedback` (feedback aceito e o `saveSpecVersion` do checkpoint 2), `scope_change` (ida a `needs_info`) e `scope_decision` (volta a `ready` pela decisão no console); o `issue.comment_requested` ganha os `reason` `feedback`, `override` e `scope_change`. Eventos da feature 013: `plan_task.completed` e `plan_task.reverted` (ator `agent` em nome do dev, ou `user`; payload: `code` e `commitSha`), `gate.recorded` (payload: `agent`, `result`, `cycle`, `iteration`, `commitSha` e a contagem de achados por severidade; nunca o resumo nem os achados). O `issue.transitioned` ganha o `trigger` `gates` (ator `system`; payload com `iteration`, `limit` e `reason`: `passed`, `failed`, `limit_reached` ou `gate_error`), e o `issue.comment_requested`, o `reason` `escalated`. `checkpoint.approved` (feature 011; ator `user`) leva `spec_version` e, no payload, `checkpoint` (`plan`) e `approverId`. Eventos da feature 014: `checkpoint.approved` com `checkpoint: implementation` (payload com `commitSha`, o commit aprovado pelos gates; sem transição) e `pull_request`; `pull_request.opened` e `pull_request.reused` (ator `user`; payload: `pullRequestId`, `number`, `repositoryId`, `commitSha`; nunca o título nem a descrição), `pull_request.ready_for_review` (ator `user`), `pull_request.review_submitted` (ator `webhook`; payload: `pullRequestId`, `state` (`approved` ou `changes_requested`), `reviewerLogin`, `reviewUrl` e `feedbackId` quando a revisão virou feedback; nunca o texto), `pull_request.merged`, `pull_request.closed` e `pull_request.reopened` (ator `webhook`). O `feedback.submitted` do revisor tem ator `webhook` (`github`) e leva `reviewerLogin` e `reviewUrl`. O `issue.transitioned` ganha o `trigger` `pull_request` (abertura e checkpoint 3 usam `checkpoint`; merge e fechamento usam `pull_request`, com `reason`: `merged`, `merged_outside_review` ou `pr_closed_unmerged`); mudanças pedidas não transicionam (a volta a `implementing` é do dev, com `trigger: api`); o `issue.comment_requested` ganha o `reason` `pull_request`. `integration.disconnected` pelo webhook `installation.deleted` do GitHub tem ator `webhook` e `reason: installation_deleted`. Em regra sugerida pela IA, `rule.version_created` tem `actor_type = system`. Os eventos `knowledge.*` levam ids, tipo, escopo, versão, tamanho e formato; nunca o título, o nome do arquivo nem o conteúdo |
| from_state | issue_state | não | em transições |
| to_state | issue_state | não | em transições |
| spec_version | int | não | |
| rule_version_ids | uuid[] | não | regras citadas |
| payload | jsonb | sim | detalhes sem dados sensíveis |
| occurred_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, occurred_at)`; `(tenant_id, issue_id, occurred_at)`; `(tenant_id, event_type, occurred_at)`; desde a feature 015, `(tenant_id, project_id, occurred_at)` e `(tenant_id, actor_id, occurred_at)`.
**Exclusão:** proibida. `REVOKE UPDATE, DELETE ON domain_events FROM app_user`; trigger que rejeita `UPDATE`/`DELETE`.
**Quem pode ler:** `audit.read` (feature 015, ADR-0019). No tenant inteiro: todos os eventos. Só em projetos: os eventos com `project_id` nesses projetos, os eventos de projeto e de repositório anteriores à 015 cujo `payload.projectId` é um desses projetos, e os eventos `rule.*` sem projeto; `role.assigned` e `role.unassigned` nunca (eventos de usuário, só para o tenant inteiro, mesmo com `project_id`). O detalhe de um evento (`GET /audit-events/{eventId}`) lê, pelos ids do payload, `feedbacks`, `overrides`, `scope_changes`, `gate_runs` e `rule_versions`. O detalhe e `GET /audit-events/actors` leem de `users` só o id e o nome (de quem o payload cita e de quem é ator ou executou um agente nos eventos do escopo; na lista de atores, também se a pessoa está ativa); o e-mail não sai por essas rotas.
**Retenção e anonimização:** os requisitos pedem 5 anos de retenção e anonimização de usuário sob pedido; nenhuma das duas rotinas existe ainda (pendência de lançamento, `docs/checklist-lancamento.md`). A auditoria mostra o nome atual do usuário pelo id.

### ScopeChange (`scope_changes`)

Mudança de escopo detectada num feedback (D6/Q2). Leva a tarefa a `needs_info`.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | sim | FK |
| feedback_id | uuid | sim | FK; único |
| affected_acceptance_criteria | text[] | sim | ex. `{AC-2}` |
| explanation | text | sim | gerada pela validação no servidor |
| return_state | issue_state | sim | `spec_review` ou `impl_review` (de onde saiu) |
| status | scope_change_status | sim | |
| decided_by | uuid | não | FK `users`; PO, ou Tech Lead se `scope_change_approver = po_or_tech_lead` |
| decided_at | timestamptz | não | |
| decision_note | text | não | |
| created_at, updated_at | timestamptz | sim | UTC |

**Único:** `(tenant_id, issue_id) WHERE status = 'pending'`. **Índices:** `(tenant_id, status)`. **Exclusão no banco:** o `app_user` não tem `DELETE` na tabela.
**Regra:** só uma mudança `pending` por tarefa. Com `issues.dor_result = passed`, aprová-la no console leva a tarefa de `needs_info` a `ready`, e recusá-la a devolve a `return_state` (o checkpoint de onde veio o feedback; desde 2026-12-17). Sem a DoR passando, a tarefa fica em `needs_info` até a entrada (feature 010) ver a DoR passar. Quando a entrada faz `needs_info → ready` com uma mudança `pending`, ela a marca `resolved_in_tracker` na mesma transação (ator `system`).

### AiUsageRecord (`ai_usage_records`)

Consumo da IA do servidor (D9). Somente inserção.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| issue_id | uuid | não | nulo em operações sem tarefa (ex. ingestão, consistência). FK composta `(tenant_id, issue_id)` → `issues` (migração `0014_issues`, feature 009) |
| operation | ai_operation | sim | |
| provider | text | sim | `anthropic` / `voyage` |
| model | text | sim | |
| input_tokens | int | sim | |
| output_tokens | int | sim | 0 para embeddings |
| created_at | timestamptz | sim | UTC |

**Índices:** `(tenant_id, created_at)`; `(tenant_id, issue_id)`.
**Somente inserção:** `REVOKE UPDATE, DELETE ON ai_usage_records FROM app_user`; trigger que rejeita `UPDATE`/`DELETE`. A tabela nasce na feature 005.

### ConsistencyFinding (`consistency_findings`)

Avisos de consistência calculados no worker (ADR-0007) e exibidos na saúde da configuração.

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK |
| kind | consistency_kind | sim | |
| repository_id | uuid | não | em `claude_md_rule` (feature 008); nulo em `rule_rule`. Sem FK: o repositório é apagado no desvínculo |
| claude_md_commit_sha | text | não | em `claude_md_rule` (feature 008): commit do arquivo julgado; nulo em `rule_rule` |
| rule_version_ids | uuid[] | sim | 1 (claude_md_rule) ou 2 (rule_rule); gravado em ordem crescente |
| explanation | text | sim | |
| resolved_at | timestamptz | não | preenchido quando uma das partes muda e o conflito some |
| created_at | timestamptz | sim | UTC |

**Único:** `(tenant_id, kind, coalesce(repository_id, uuid_nil), rule_version_ids) WHERE resolved_at IS NULL` (um achado aberto por par de regras, ou por repositório e regra; migração `0013`).
**Índices:** `(tenant_id, repository_id) WHERE resolved_at IS NULL`.
**Regra:** recalculado quando uma regra ganha versão nova ou o `CLAUDE.md` muda (webhook de push no branch padrão).
**Regra × regra (feature 005):** o job roda quando uma regra ativa ganha versão e quando uma sugerida é aprovada. Compara a regra só com regras ativas que podem valer juntas para um mesmo repositório: de tenant × qualquer uma; de projeto × tenant, o próprio projeto e os repositórios dele; de repositório × tenant, o projeto dele e o próprio repositório. `rules.consistency_checked_version` marca a versão conferida; um job diário reprocessa as que ficaram para trás. Resposta do modelo inutilizável (recusa, corte, formato) soma 1 em `rules.consistency_failures`; com 6, a versão sai da varredura diária (o worker loga o aviso) até a regra ganhar versão ou ser aprovada. O consumo de toda chamada respondida, inclusive as que falham, é gravado em `ai_usage_records` numa transação própria, antes dos achados (uma linha por modelo que respondeu, quando há fallback).
**Resolução:** quando uma das regras ganha versão ou deixa de estar ativa, os achados abertos que citam versões dela recebem `resolved_at` na mesma transação; se o conflito continuar, o job grava um achado novo com a versão nova. O job grava os achados com as linhas das duas regras travadas (`FOR SHARE`): edição, arquivamento ou desvínculo concorrente espera o commit e então resolve o achado novo.
**`CLAUDE.md` × regra (feature 008):** o worker compara o `CLAUDE.md` validado do repositório (lido do GitHub no `claude_md_commit_sha`; o conteúdo não é gravado, ADR-0011) com as regras ativas efetivas dele (tenant, projeto e repositório) e grava um achado por regra em conflito, com `repository_id` e `claude_md_commit_sha`. Roda por evento, sem varredura agendada: quando o conteúdo validado muda (vínculo, revalidação sob demanda ou push; job por repositório, com espera de 60 s) e quando uma regra ativa ganha versão ou uma sugerida é aprovada (job por regra, encadeado depois da checagem regra × regra, tanto quando ela conclui quanto quando a versão desiste por chegar ao teto de respostas inutilizáveis do modelo). Para cortar chamadas: repositório sem arquivo, sem regra ativa efetiva ou com `claude_md_consistency_sha256` igual ao hash atual não chama o modelo; o job da regra agrupa os repositórios pelo hash do arquivo e faz uma chamada por conteúdo distinto; o job do arquivo copia os achados de outro repositório do tenant já comparado com o mesmo hash e as mesmas versões de regra. O consumo de toda chamada respondida é gravado em `ai_usage_records` (`consistency_check`) numa transação própria, antes dos achados.
**Resolução (`claude_md_rule`):** conteúdo validado novo → os achados abertos do repositório são trocados pelos do conteúdo novo; `CLAUDE.md` removido ou repositório desvinculado → resolvidos na mesma transação, sem IA; regra com versão nova ou inativa → resolvidos pela mesma regra dos achados `rule_rule` (citam a versão antiga).

### WebhookDelivery (`webhook_deliveries`)

| Campo | Tipo | Obrigatório | Regras |
|---|---|---|---|
| id | uuid | sim | |
| tenant_id | uuid | sim | FK. GitHub: pela instalação (`installation.id` → `integrations.external_account_id`); Jira: pelo `integrationId` da rota (ADR-0008) |
| provider | integration_provider | sim | |
| delivery_id | text | sim | GitHub: `X-GitHub-Delivery`; Jira: `X-Atlassian-Webhook-Identifier`; único por `(tenant_id, provider)` (idempotência) |
| event_type | text | sim | |
| status | text | sim | `received` / `processed` / `ignored` / `failed` |
| error | text | não | |
| received_at | timestamptz | sim | UTC |
| processed_at | timestamptz | não | UTC |

**Retenção:** 30 dias. O job diário `webhooks.deliveries.purge` (05:00 UTC, fila `workflow`, feature 009) chama a função `SECURITY DEFINER` `purge_webhook_deliveries(before)`, que apaga as entregas recebidas antes de `before` em todos os tenants e devolve a contagem.
**Feature 003:** a tabela nasce aqui e grava só as entregas processadas (push no branch padrão de repositório vinculado).
**Feature 009:** entrega não tratada de tenant conhecido (instalação do GitHub com integração ativa; integração do Jira não desconectada, do mesmo site e com o webhook que casou) é gravada como `ignored`. Desde a 010, tarefa criada ou editada no Jira (campos título, descrição, tipo, prioridade, responsável ou a label `issue-pilot`) também é enfileirada: fica `processed` se a tarefa está ou entrou na pipeline e `ignored` se não. Entrega do Jira enfileirada fica `received` até o worker terminar (`processed` ou `ignored`); se a fila recusar, `failed` (código `queue`); se o processamento falhar nas 3 tentativas do job, `failed` (código `internal`).
**Reentrega:** o único `(tenant_id, provider, delivery_id)` barra a repetição de entrega `processed`. Entrega `failed`, ou `received` há mais de 5 minutos (processo interrompido), é retomada pela reentrega do fornecedor (mesmo `delivery_id`): a linha volta a `received` (com `received_at` da reentrega) e é processada de novo.

## Regras de integridade entre entidades

- Toda FK entre tabelas de negócio é composta com `tenant_id`; é impossível referenciar linha de outro tenant. Exceções sem FK, conferidas no service dentro de `withTenant`: `rules.scope_id` (o repositório pode ser apagado e a regra fica), `knowledge_documents.scope_id` e `knowledge_chunks.scope_id` (pelo mesmo motivo), `consistency_findings.rule_version_ids` (array) e `consistency_findings.repository_id` (o repositório é apagado no desvínculo e o achado resolvido fica).
- `issues.state` só muda pela máquina de estados; cada mudança grava um `domain_events` com `from_state`/`to_state` na mesma transação.
- `spec_versions`, `rule_versions`, `gate_runs`, `ai_usage_records` e `domain_events` são somente inserção.
- Um `pull_requests` só é criado (ou reaproveitado) se o head da branch no GitHub for o `commit_sha` dos `gate_runs` aprovados da última iteração do ciclo atual e o checkpoint 2 estiver aprovado nesse ciclo (`issues.impl_approved_gate_cycle = gate_cycle`), sem feedback liberado à espera de versão. A aprovação do checkpoint 3 confere o head de novo.
- Um feedback de origem `reviewer` só nasce de uma revisão com mudanças pedidas num PR da tarefa em `in_code_review`; a versão que o aplica só é salva com a tarefa em `implementing`, e `implementing → quality_check` espera por ela.
- `plan_tasks.code` nunca é reaproveitado dentro de uma spec (o servidor confere o código novo contra todos os já usados, inclusive os invalidados); tarefas `invalidated` não mudam mais de status (uma nova tarefa é criada); a que já tinha sido concluída ganha o registro da reversão.
- `specs.approved_version` só é definido na transição `spec_review → spec_approved` (`POST /issues/{issueKey}/approvals`, na mesma transação) e precisa ser igual a `current_version`.
- Um `override` só pode ser `approved` por usuário com `overrides.approve` no projeto da tarefa e diferente de `requested_by`, e só com a tarefa no estado do checkpoint do feedback.
- Uma versão de spec criada de um feedback (`created_from_feedback_id`) exige o feedback liberado e sem versão; as regras com override aprovado para ele (versão exata) não barram essa versão (ADR-0015).
- O tenant sempre tem ao menos um `role_assignments` de `tenant_admin` sem `project_id`.
- Só os `knowledge_chunks` da versão `indexed` mais recente de um documento não arquivado entram na busca.
- Um repositório pertence a um único projeto; uma tarefa pertence ao projeto cujo `issue_tracker_project_key` corresponde à chave da tarefa.

## Dados iniciais (seed)

- Ao criar um tenant: os 5 papéis base com as permissões da matriz do PRD §2 e mapeamento de status padrão só com labels (`ip:<estado>` para cada estado).
- Desenvolvimento local: tenants "Acme" e "Globex" (para testes de isolamento), um usuário por papel em cada um, um projeto com repositório e regras de exemplo do documento de visão ("nunca registrar dados pessoais em logs", "toda rota pública exige autenticação", "migrações precisam ser reversíveis"). Só as regras têm comando hoje: `pnpm db:seed:rules --tenant <slug>` grava as três num tenant existente (feature 005); o seed completo ainda não foi implementado.
