# Infraestrutura e operação

> Decisões em `specs/adr/0006-hospedagem.md` e `specs/adr/0007-ia-no-servidor.md`.

## Componentes

| Componente | O que é | Roda onde |
|---|---|---|
| `apps/api` | NestJS multi-tenant | ECS Fargate |
| `apps/worker` | BullMQ: ingestão RAG, sugestão de regras, consistência, sincronização com o issue tracker, webhooks, timeouts | ECS Fargate |
| `apps/web` | console Next.js | ECS Fargate |
| `apps/mcp-server` | ferramentas MCP do plugin | máquina do dev (stdio, iniciado pelo `.mcp.json` do plugin); chama a API por HTTPS |
| `plugin/` | plugin do Claude Code | máquina do dev; distribuído por marketplace Git próprio |
| PostgreSQL 16 + pgvector | dados, RLS e vetores | RDS |
| Redis | filas e códigos de device flow | ElastiCache |
| S3 | documentos da base de conhecimento (prefixo `tenants/{tenantId}/`) | S3 com SSE-KMS e versionamento |

## Ambientes

Domínio `issuepilot.com.br` (ADR-0006), registrado no Registro.br. Fica num lugar só: `infra/terraform/envs/*/terraform.tfvars` e `.env`. O DNS continua no Registro.br, sem custo, até a fase 2 da configuração. Nessa fase ele passa para o Route 53.

| Ambiente | URL | Deploy | Banco | Quem aprova |
|---|---|---|---|---|
| local | http://localhost:3000 | `docker compose up` (Postgres+pgvector, Redis, MinIO, migrate, api, worker, web e `proxy` Caddy que imita o roteamento do ALB) | container local | — |
| preview | — (não há no MVP) | — | — | — |
| staging | https://staging.issuepilot.com.br | automático na `main` (GitHub Actions) | RDS `db.t4g.micro`, single-AZ, desligável fora do horário | — |
| produção | https://app.issuepilot.com.br | manual (workflow com environment protegido) | RDS `db.t4g.small`, backup + PITR | Luigi |

Roteamento no ALB: `/api/*` → `api`; demais rotas → `web`.

## Provedores

- **Aplicação:** AWS ECS Fargate (sa-east-1), imagens no ECR.
- **Banco:** Amazon RDS PostgreSQL 16 com extensão `vector`.
- **Filas:** Amazon ElastiCache for Redis.
- **Arquivos:** Amazon S3; MinIO no ambiente local.
- **KMS (criptografia por tenant):** AWS KMS: uma chave-mestra por ambiente, uma chave de dados por tenant (envelope encryption).
- **Autenticação:** WorkOS AuthKit (ADR-0005).
- **IA no servidor:** Claude API (Anthropic) e Voyage AI `voyage-3.5` (ADR-0007).
- **E-mail:** convites enviados pelo WorkOS; sem e-mail transacional próprio no MVP.
- **Domínio e DNS:** `issuepilot.com.br` no Registro.br; a partir da fase 2, DNS no Route 53 + certificados do ACM.
- **Infraestrutura como código:** Terraform em `infra/terraform/` (`modules/` + `envs/staging`, `envs/production`), estado em S3 com lock (DynamoDB). O agente escreve; Luigi aplica.

## Terraform

| Pasta | O que cria | Estado |
|---|---|---|
| `infra/terraform/bootstrap` | bucket do estado (`issue-pilot-tfstate-<conta>`) e tabela de lock | local (uma vez por conta) |
| `infra/terraform/envs/shared` | OIDC do GitHub Actions, ECR (`issue-pilot/{api,worker,web,migrate}`, tags imutáveis), papel `issue-pilot-github-build` (push no ECR, só da `main`), AWS Budgets | S3 `shared/` |
| `infra/terraform/envs/staging`, `envs/production` | um `modules/environment` cada: VPC, RDS, ElastiCache, S3, KMS, Secrets Manager, ALB, ECS, papel de deploy, alarmes | S3 `staging/`, `production/` |

Decisões de desenho do módulo `environment`:

- **Sem NAT Gateway** (~US$ 40/mês por ambiente): ALB e tasks em sub-redes públicas, tasks com IP público e entrada aceita só do security group do ALB; RDS e Redis em sub-redes privadas sem rota para a internet.
- **Imagem trocada pelo pipeline, não pelo Terraform:** o serviço ignora `task_definition`. Mudou variável/segredo no Terraform? Rode um deploy (workflow manual) para as tasks pegarem a revisão nova.
- **Segredos:** três segredos JSON por ambiente. `<ambiente>/runtime` e `<ambiente>/db-admin` são gerados pelo Terraform (URLs do banco com `app_user`/`migrator`/master, Redis com TLS e auth token, `WORKOS_COOKIE_PASSWORD`, `PLATFORM_ADMIN_TOKEN`). `<ambiente>/external` é criado vazio e preenchido à mão.
- **KMS:** uma chave por ambiente para dados de tenant (`KMS_KEY_ID` e SSE-KMS do bucket). RDS e Secrets Manager usam as chaves gerenciadas da AWS.
- **S3:** a task role só alcança `tenants/*`; versões antigas expiram em 30 dias (assim a exclusão de tenant se completa em até 30 dias).
- **HTTPS só com hosted zone:** com `route53_zone_id` preenchido, o Terraform emite o certificado no ACM, liga o HTTPS e cria o registro `app.`/`staging.`. Com `route53_zone_id = null` o ambiente fica em HTTP no DNS do ALB (`APP_URL` = `http://<alb>`).
- **Staging** em FARGATE_SPOT; **produção** em FARGATE, RDS com deletion protection e snapshot final.

Custo estimado (on-demand em sa-east-1, conferir na AWS Pricing Calculator antes de aplicar):

| Item | Staging | Produção |
|---|---|---|
| ALB | ~US$ 25 | ~US$ 25 |
| ECS (3 tasks de 0,25 vCPU / 0,5 GB) | ~US$ 15 (Spot) | ~US$ 46 |
| RDS (+ 20 GB gp3 e backup) | ~US$ 24 (`db.t4g.micro`) | ~US$ 47 (`db.t4g.small`) |
| ElastiCache `cache.t4g.micro` | ~US$ 18 | ~US$ 18 |
| IPv4 públicos (ALB + tasks) | ~US$ 18 | ~US$ 18 |
| KMS, Secrets Manager, CloudWatch, SNS | ~US$ 5 | ~US$ 6 |
| **Total** | **~US$ 105** | **~US$ 160** |

Mais ~US$ 2 do ECR e do estado: **~US$ 270/mês** com os dois ambientes ligados o tempo todo, abaixo do teto de US$ 350. Ainda não implementado: desligar staging fora do horário (EventBridge Scheduler parando o RDS e zerando os serviços).

### Custo por fase (decidido em 2026-12-04)

O custo recorrente só começa no lançamento. Staging continua igual à produção (ECS, RDS, ElastiCache, ALB), mas é **efêmero**: sobe com `terraform apply` para validar e é destruído depois (ver "Primeira configuração").

| Fase | O que existe na AWS | Custo |
|---|---|---|
| A. Desenvolvimento até o MVP | só `bootstrap` e `shared`; tudo roda no `docker compose`; CI no GitHub Actions; `DEPLOY_STAGING_ENABLED` ausente | ~US$ 0 (mais o uso da Claude API em desenvolvimento) |
| B. Validação antes do lançamento | domínio + hosted zone; staging ligado só durante a validação | ~US$ 3,50 por dia de staging + ~US$ 15/ano do domínio |
| C. Lançamento | produção ligada; staging sobe só antes de releases | ~US$ 160/mês + staging nos dias em que estiver ligado |

Webhooks e callbacks em desenvolvimento usam túnel gratuito (smee.io, cloudflared) em vez de um ambiente na AWS.

## Segredos

- Guardados em: AWS Secrets Manager, injetados como variáveis de ambiente nas tasks do ECS. No local, `.env` (nunca commitado).
- Lista completa de variáveis: `.env.example`.
- Credenciais de integração dos tenants **não** são variáveis de ambiente: ficam no banco, criptografadas com a chave do tenant via KMS.
- **O agente nunca lê, imprime ou commita valores de segredos.**

## Pipeline

1. PR aberto → CI (`.github/workflows/ci.yml`): lint, typecheck, testes (inclusive isolamento RLS contra Postgres real), testes de aceite, build
2. Merge na `main` → `deploy-staging.yml`: o mesmo CI, build das imagens (`infra/scripts/build-images.sh`, tag = SHA), push no ECR, migrações (`pnpm db:migrate` com o papel `migrator`) e deploy em staging
3. Aprovação manual → `deploy-production.yml` (Actions → "Deploy produção" → Run workflow): promove para produção a mesma imagem que está em staging, ou um SHA informado (migração destrutiva só com aprovação humana explícita)

O deploy (`infra/scripts/deploy-ecs.sh`) roda nesta ordem:

1. confere a versão: SHA completo de um commit da `main`, com as quatro imagens no ECR;
2. **guarda de migração destrutiva** (`infra/scripts/check-destructive-migrations.sh`): procura `DROP TABLE/COLUMN/…`, `TRUNCATE`, `DELETE FROM`, `UPDATE … SET`, `ALTER COLUMN … TYPE` e `RENAME` nas migrações novas desde o último deploy do ambiente. Se encontrar, o deploy para; para seguir, rode o workflow à mão com `confirmar_migracao_destrutiva` marcado (vale também para staging: o merge não conta como aprovação);
3. `pnpm db:bootstrap` como task avulsa no ECS: automático no primeiro deploy do ambiente, ou com `rodar_db_bootstrap`;
4. `pnpm db:migrate` como task avulsa (os logs ficam no CloudWatch, `/ecs/issue-pilot-<ambiente>/migrate`, e não são copiados para o GitHub);
5. nova revisão das task definitions de `api`, `worker` e `web` com a imagem do SHA; espera estabilizar e falha se o circuit breaker do ECS tiver desfeito o deploy;
6. grava o SHA em `/issue-pilot/<ambiente>/deployed-revision` (SSM).

Credenciais: o GitHub assume papéis da AWS por OIDC, sem chave de acesso guardada. O papel de deploy de cada ambiente só aceita jobs do environment homônimo do GitHub, então a aprovação do environment `production` acontece antes de o job conseguir qualquer credencial.

## Primeira configuração (manual, uma vez)

O agente não aplica Terraform nem mexe nos painéis. A configuração tem duas fases, para que o custo só comece perto do lançamento.

### Fase 1 — agora (custo zero ou centavos)

| Item | Custo |
|---|---|
| `bootstrap` (bucket do estado + tabela de lock sob demanda) | centavos/mês |
| `envs/shared` (OIDC, papéis IAM, ECR vazio, 1 AWS Budget) | US$ 0 enquanto o ECR estiver vazio (os 2 primeiros budgets são grátis) |
| Default branch, regra da `main` | US$ 0 |

1. Um usuário/perfil com permissão de administrador na conta, região `sa-east-1`, configurado no AWS CLI da sua máquina.
2. `cd infra/terraform/bootstrap && terraform init && terraform apply` e anote `state_bucket`.
3. (Opcional, mas recomendado: liga o alerta de orçamento) `cd ../envs/shared && terraform init -backend-config="bucket=<state_bucket>"` e
   `TF_VAR_alert_email=<seu e-mail> terraform apply` (teto do AWS Budgets: US$ 350, da spec de requisitos não funcionais). Anote `github_build_role_arn`.
4. GitHub → Settings → **General → Default branch:** `main` e **Branches:** regra para `main` (ver "GitHub" abaixo, itens 1 e 2).

Sem a variável `DEPLOY_STAGING_ENABLED`, o merge na `main` roda só o CI: nada é publicado no ECR e nada é criado na AWS.

### Fase 2 — perto do lançamento (começa a cobrar: ~US$ 105/mês staging, ~US$ 160/mês produção)

**Domínio** (antes do Terraform dos ambientes; a hosted zone custa US$ 0,50/mês)

1. Route 53 → Hosted zones → **Create hosted zone** → `issuepilot.com.br`, tipo **Public**. Anote o **Hosted zone ID** e os 4 servidores do registro `NS`.
2. Se o domínio já tiver registros no Registro.br (e-mail, site), recrie-os na hosted zone **antes** do passo 3.
3. Registro.br → domínio → **DNS → Alterar servidores DNS** → cole os 4 servidores `NS` da AWS. A propagação leva de minutos a algumas horas (`nslookup -type=NS issuepilot.com.br` mostra quando terminou).
4. Preencha `route53_zone_id` em `envs/staging/terraform.tfvars` e `envs/production/terraform.tfvars` com o Hosted zone ID.

**AWS**

1. Para cada ambiente (`envs/staging`, depois `envs/production`):
   `terraform init -backend-config="bucket=<state_bucket>"` e `TF_VAR_alert_email=<seu e-mail> terraform apply`. Anote `app_url`, `github_deploy_role_arn` e `external_secret_name`. Até o primeiro deploy, os serviços ficam tentando baixar a imagem `:initial`, que não existe: é esperado.
2. Commite os `.terraform.lock.hcl` gerados.
3. Preencha o segredo `issue-pilot-<ambiente>/external` (só existe depois do passo 1) com um JSON com **todas** as chaves abaixo (use `""` para o que ainda não existe; uma chave faltando impede a task de subir). Pelo AWS CLI, com o JSON num arquivo **fora do repositório** (apague o arquivo depois):
   `aws secretsmanager put-secret-value --region sa-east-1 --secret-id issue-pilot-<ambiente>/external --secret-string file://<caminho>/external.json`.
   Pelo console: Secrets Manager → Secrets → `issue-pilot-<ambiente>/external` → card "Secret value" → "Retrieve secret value" → "Edit" (ou "Set secret value", se o segredo ainda estiver vazio) → aba "Plaintext".
   ```json
   {
     "WORKOS_API_KEY": "", "WORKOS_CLIENT_ID": "",
     "ANTHROPIC_API_KEY": "", "VOYAGE_API_KEY": "",
     "JIRA_OAUTH_CLIENT_ID": "", "JIRA_OAUTH_CLIENT_SECRET": "",
     "GITHUB_APP_ID": "", "GITHUB_APP_SLUG": "", "GITHUB_APP_PRIVATE_KEY": "",
     "GITHUB_APP_WEBHOOK_SECRET": "", "GITHUB_APP_CLIENT_ID": "", "GITHUB_APP_CLIENT_SECRET": "",
     "SENTRY_DSN": ""
   }
   ```
   Use valores diferentes em staging e produção (checklist de lançamento).
4. Confirme a inscrição do e-mail nos tópicos SNS `issue-pilot-<ambiente>-alerts` (a AWS manda um link).

**GitHub** (repositório → Settings). Os itens 1 e 2 são da fase 1; os demais, da fase 2.

1. **General → Default branch:** `main` (hoje o padrão do remoto é `feat/001-tenancy-rbac`; o botão "Run workflow" só aparece para workflows que estão no branch padrão).
2. **Branches → regra para `main`:** exigir PR e os checks do CI ("Lint, typecheck, testes e build", "docker compose sobe o ambiente local", "Specs sem placeholders…").
3. **Secrets and variables → Actions → Variables (Repository):** `AWS_BUILD_ROLE_ARN` = `github_build_role_arn` e, por último, `DEPLOY_STAGING_ENABLED` = `true` (liga o deploy automático de staging).
4. **Environments → New environment `staging`:** "Deployment branches and tags" → "Selected branches" → `main`. Variáveis do environment: `AWS_DEPLOY_ROLE_ARN` (saída de `envs/staging`) e `APP_URL` (`app_url`).
5. **Environments → New environment `production`:** "Required reviewers" → Luigi; marque "Prevent self-review" só se houver outro revisor; "Deployment branches" → `main`. Variáveis: `AWS_DEPLOY_ROLE_ARN` e `APP_URL` de `envs/production`. Revisor obrigatório em environment de repositório **privado** exige plano GitHub Pro/Team; sem ele, a proteção não é aplicada.

**Provedores externos** (callbacks com a `APP_URL` de cada ambiente)

- WorkOS: redirect URI `<APP_URL>/auth/callback` (com staging em HTTP, confira se o ambiente do WorkOS aceita redirect HTTP).
- Jira (Atlassian): callback `<APP_URL>/api/integrations/jira/oauth/callback`.
- GitHub App (ADR-0008): Webhook URL `<APP_URL>/api/webhooks/github` com o segredo `GITHUB_APP_WEBHOOK_SECRET`; Callback URL `<APP_URL>/api/integrations/github/oauth/callback` e "Request user authorization (OAuth) during installation" marcado (com ele o Setup URL fica desabilitado e o GitHub volta pelo Callback URL); marque também "Redirect on update". Eventos: push, pull_request, pull_request_review.
- Jira: o webhook não é configurado à mão; a API registra um por integração, todos na URL única `<API_URL>/webhooks/jira` (ADR-0012), ao conectar.

Primeiro deploy: depois disso, um merge na `main` (ou "Deploy staging" → Run workflow) constrói as imagens, roda `db:bootstrap`, as migrações e sobe os serviços.

Staging sem uso pode ser destruído (`terraform destroy` em `envs/staging`; o banco de staging não tem proteção contra exclusão nem snapshot final) e recriado na véspera de um teste. Antes, apague a variável `DEPLOY_STAGING_ENABLED` e o parâmetro `/issue-pilot/staging/deployed-revision` (assim o próximo deploy roda o `db:bootstrap` de novo).

## Perguntas em aberto

- **Papéis do banco no RDS:** `packages/db/bootstrap/roles.sql` roda `ALTER SCHEMA public OWNER TO migrator` e `ALTER DEFAULT PRIVILEGES FOR ROLE migrator`. No RDS o usuário master não é superusuário e, no Postgres 16, pode precisar ser membro de `migrator` para isso. Ainda não foi testado contra RDS. Se falhar, a task `db-bootstrap` do primeiro deploy de staging falha antes de qualquer serviço ser trocado (o log fica em `/ecs/issue-pilot-staging/migrate`). A correção provável é um `GRANT migrator TO CURRENT_USER` no `roles.sql`, mas isso fica para quando o erro aparecer.
- **Lock do estado:** o README pede DynamoDB, que o Terraform marcou como obsoleto (≥ 1.11) em favor do lock nativo do S3 (`use_lockfile = true`). Manter DynamoDB ou trocar?
- **Alarmes da aplicação:** fila de sync parada, ingestão falhando, webhooks rejeitados e consumo anormal de IA precisam de métricas publicadas pelo worker/api (CloudWatch EMF). Entram em qual feature?

## Observabilidade

- **Logs:** JSON estruturado com `tenant_id` e `request_id`, sem dados pessoais nem tokens; CloudWatch Logs, retenção de 30 dias.
- **Erros:** Sentry (api, worker, web).
- **Uptime / alertas:** CloudWatch Alarms (health check do ALB, fila de sync parada > 10 min, 5xx > 2%, ingestão falhando, webhooks rejeitados, consumo de IA anormal) → e-mail via SNS. AWS Budgets em 80% (US$ 280) e 100% (US$ 350) do teto de infraestrutura AWS. As APIs pagas (Claude API, Voyage, WorkOS; teto de US$ 150) não passam pela AWS: acompanhe nos painéis de cada fornecedor e em `ai_usage_records`.

## Backup e recuperação

- **Backup do banco:** RDS com backup automático diário e PITR; retenção de 30 dias (produção) e 7 dias (staging). S3 com versionamento.
- **Teste de restauração:** trimestral, restaurando o snapshot mais recente numa instância temporária e rodando os testes de isolamento contra ela.
- **Rollback de deploy:** automático quando a versão nova não estabiliza (circuit breaker do ECS). Manual: rode "Deploy produção" com o SHA anterior em `versao` (em staging, reverta o commit na `main`) (as imagens são imutáveis e ficam as 50 últimas no ECR), ou `aws ecs update-service --task-definition <anterior>`. O redeploy não desfaz migrações: elas são sempre reversíveis e o rollback de schema (`pnpm db:migrate:down`) só acontece com aprovação.
- **Exclusão de tenant (LGPD):** rotina dedicada que apaga banco, vetores e objetos do prefixo `tenants/{tenantId}/`; exige aprovação humana.
