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

Domínio provisório `issue-pilot.example`; troca em um lugar só (`infra/terraform/envs/*/terraform.tfvars` e `.env`) antes do lançamento.

| Ambiente | URL | Deploy | Banco | Quem aprova |
|---|---|---|---|---|
| local | http://localhost:3000 | `docker compose up` (Postgres+pgvector, Redis, MinIO, migrate, api, worker, web e `proxy` Caddy que imita o roteamento do ALB) | container local | — |
| preview | — (não há no MVP) | — | — | — |
| staging | https://staging.issue-pilot.example | automático na `main` (GitHub Actions) | RDS `db.t4g.micro`, single-AZ, desligável fora do horário | — |
| produção | https://app.issue-pilot.example | manual (workflow com environment protegido) | RDS `db.t4g.small`, backup + PITR | Luigi |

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
- **Domínio e DNS:** Route 53 + ACM (certificados); domínio provisório até o lançamento.
- **Infraestrutura como código:** Terraform em `infra/terraform/` (`modules/` + `envs/staging`, `envs/production`), estado em S3 com lock (DynamoDB). O agente escreve; Luigi aplica.

## Segredos

- Guardados em: AWS Secrets Manager, injetados como variáveis de ambiente nas tasks do ECS. No local, `.env` (nunca commitado).
- Lista completa de variáveis: `.env.example`.
- Credenciais de integração dos tenants **não** são variáveis de ambiente: ficam no banco, criptografadas com a chave do tenant via KMS.
- **O agente nunca lê, imprime ou commita valores de segredos.**

## Pipeline

1. PR aberto → CI: lint, typecheck, testes (inclusive isolamento RLS contra Postgres real), testes de aceite, build
2. Merge na `main` → build das imagens, push no ECR, migrações (`pnpm db:migrate` com o papel `migrator`) e deploy em staging
3. Aprovação manual → deploy em produção (migração destrutiva só com aprovação humana explícita)

## Observabilidade

- **Logs:** JSON estruturado com `tenant_id` e `request_id`, sem dados pessoais nem tokens; CloudWatch Logs, retenção de 30 dias.
- **Erros:** Sentry (api, worker, web).
- **Uptime / alertas:** CloudWatch Alarms (health check do ALB, fila de sync parada > 10 min, 5xx > 2%, ingestão falhando, webhooks rejeitados, consumo de IA anormal) → e-mail via SNS. AWS Budgets em 80% e 100% do teto de US$ 500.

## Backup e recuperação

- **Backup do banco:** RDS com backup automático diário e PITR; retenção de 30 dias (produção) e 7 dias (staging). S3 com versionamento.
- **Teste de restauração:** trimestral, restaurando o snapshot mais recente numa instância temporária e rodando os testes de isolamento contra ela.
- **Rollback de deploy:** redeploy da task definition anterior do ECS (`aws ecs update-service --task-definition <anterior>`); migrações são sempre reversíveis e o rollback de schema só acontece com aprovação.
- **Exclusão de tenant (LGPD):** rotina dedicada que apaga banco, vetores e objetos do prefixo `tenants/{tenantId}/`; exige aprovação humana.
