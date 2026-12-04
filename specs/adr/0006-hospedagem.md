# ADR-0006 — Hospedagem e infraestrutura

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

Clientes B2B sujeitos à LGPD, credenciais de integração criptografadas por tenant (KMS), Postgres com pgvector e RLS, Redis para filas, storage de documentos. Orçamento de até US$ 350/mês de infraestrutura no primeiro ano, e um dev mais IA operando.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| AWS sa-east-1 | Dados no Brasil; KMS, Secrets Manager, RDS com pgvector, S3 e ECS no mesmo provedor; bem aceito por clientes enterprise | Mais caro e mais trabalhoso que PaaS |
| Fly.io + Neon + Upstash + R2 | Barato e simples | Dados fora do Brasil não garantidos; KMS em terceiro |
| GCP southamerica-east1 | Dados no Brasil, serviços equivalentes | Sem vantagem clara sobre AWS para o perfil de cliente |

## Decisão

**AWS sa-east-1**, com:
- **Computação:** ECS Fargate, um serviço para cada app (`api`, `worker`, `web`) atrás de um ALB; `/api/*` → api, demais rotas → web.
- **Dados:** RDS PostgreSQL 16 (com `pgvector`), ElastiCache Redis, S3 (SSE-KMS, versionamento).
- **Segredos e chaves:** AWS Secrets Manager (injetados nas tasks do ECS) e AWS KMS (chave-mestra para envelope encryption das credenciais dos tenants).
- **Observabilidade:** CloudWatch Logs e Alarms; Sentry para erros.
- **IaC:** Terraform em `infra/terraform/`, um diretório por ambiente, estado em S3 com lock.
- **Ambientes:** local (docker compose), staging (deploy automático na `main`), produção (manual com aprovação). Sem preview por PR no MVP.
- **Domínio:** `issuepilot.com.br`, registrado no Registro.br (definido em 2026-12-04, no lugar do provisório `issue-pilot.example`): `app.` em produção, `staging.` em staging; a raiz fica reservada. O DNS fica no Registro.br (sem custo) até a validação pré-lançamento, quando passa para uma hosted zone do Route 53 (certificados do ACM e HTTPS). O domínio fica num só lugar: variáveis do Terraform e `.env`.

## Consequências

- **Positivas:** dados no Brasil; todos os serviços gerenciados num provedor; KMS nativo.
- **Negativas / riscos aceitos:** custo mínimo mais alto que PaaS (instâncias pequenas e staging desligável fora do horário para caber no teto); mais IaC para manter.
- **O que precisaria acontecer para revermos:** custo acima do teto com poucos tenants, ou exigência de multi-região.
