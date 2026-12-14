# Constituição do projeto

> Princípios inegociáveis. Curto e específico. Cada regra aqui vale para todas as features.
> Se uma regra deixar de fazer sentido, mude-a por ADR, nunca em silêncio.

## 0. Princípios de produto (decidem trade-offs)

1. **Spec é a fonte de verdade.** Nada é implementado sem spec aprovada; toda mudança altera primeiro a spec.
2. **Humano no loop nos pontos certos:** três checkpoints obrigatórios (plano, implementação, PR).
3. **Regras da empresa acima de pedidos individuais.** Conflito é bloqueado e explicado citando a regra; override só por papel autorizado e sempre auditado.
4. **Incremental, nunca refazer tudo.** Feedback gera delta; a próxima execução implementa só o delta.
5. **Qualidade antes de avançar.** Só se chega a um checkpoint com os quality gates bloqueantes passando.
6. **Agnóstico de ferramenta.** Jira, GitHub etc. ficam atrás de adapters; o domínio não conhece fornecedor.
7. **Multi-tenant e auditável por padrão.**
8. **Status sempre sincronizado** com a ferramenta de tarefas do cliente.
9. **O padrão do projeto é lei:** a IA segue o `CLAUDE.md` do repositório do cliente.
10. **CLI para devs, UI para o resto.**

## 1. Stack (detalhes e motivos em `specs/adr/0001-stack.md`)

| Camada | Escolha |
|---|---|
| Linguagem | TypeScript (strict) em tudo |
| Frontend | Next.js (App Router) + TypeScript — `apps/web` (console) |
| Backend / API | NestJS — `apps/api`; workers com BullMQ — `apps/worker` |
| MCP server | SDK oficial de MCP para TypeScript — `apps/mcp-server` |
| Banco de dados | PostgreSQL 16 + Row-Level Security + pgvector |
| ORM / acesso a dados | Drizzle ORM + drizzle-kit (migrações), só em `packages/db` |
| Filas | Redis + BullMQ |
| Arquivos | Amazon S3 (MinIO no ambiente local) |
| Autenticação | WorkOS AuthKit (console) + tokens de CLI emitidos pela API via device flow (ADR-0005) |
| Hospedagem | AWS sa-east-1: ECS Fargate, RDS PostgreSQL, ElastiCache Redis, S3, KMS, Secrets Manager; IaC com Terraform (ADR-0006) |
| Testes | Vitest (unitário/integração) + Playwright (e2e do console) + playwright-bdd para os `.feature` de `tests/acceptance/` |
| IA no servidor | Claude API (validação de conflito, sugestão de regras, achados de consistência) via `packages/ai`; Voyage AI `voyage-3.5` para embeddings (ADR-0007) |
| Observabilidade | CloudWatch (logs, alarmes) + Sentry |
| Componentes de UI | shadcn/ui + Tailwind, tema gerado de `design/tokens.json` |
| Validação | Zod (`packages/contracts`) |
| Monorepo / pacotes | pnpm workspaces + Turborepo |

Não adicione dependências novas sem justificar no `plan.md` da feature.

## 2. Arquitetura

```
apps/
  api/          NestJS; um módulo por domínio: identity, projects, company-profile, issue-templates, workflow, specs, rules, knowledge, integrations, audit, config-health
  web/          Next.js; console sem código
  mcp-server/   ferramentas MCP consumidas pelo plugin; chama a API com o token do dev
  worker/       BullMQ: ingestão RAG, sincronização com o issue tracker, webhooks
plugin/         plugin do Claude Code: commands, agents, skills, templates, hooks, .mcp.json
packages/
  domain/       entidades, máquina de estados, eventos de domínio (sem I/O, sem fornecedor)
  contracts/    schemas Zod espelhando contracts/openapi.yaml
  db/           schema Drizzle, migrações, cliente com contexto de tenant (único lugar que importa o ORM)
  integrations/ interfaces IssueTrackerProvider, GitProvider, WebhookHandler + adapters (jira, github)
  knowledge/    extração, chunking, embeddings, busca
  rules/        motor de regras e checagem de conflito
  ai/           clientes da Claude API e da Voyage atrás de interfaces; prompts versionados; registro de consumo
  config/       eslint, tsconfig, prettier
```

- `packages/domain` não importa nada de `packages/integrations`, `packages/db` nem SDKs de fornecedor. Fornecedores entram só por interfaces injetadas.
- Regras de negócio ficam em serviços de domínio; controllers só validam entrada (Zod) e chamam serviços.
- Toda entrada externa (HTTP, webhook, MCP, arquivo) é validada com schema na borda.
- Todo acesso a dados passa por `packages/db`; apps nunca importam o Drizzle direto.
- Toda transição de estado passa pela máquina de estados de `packages/domain` e grava um `DomainEvent` na mesma transação.
- Sincronização com o issue tracker é assíncrona (worker), idempotente e com retry.
- A IA de spec e código roda no Claude Code do dev (ADR-0002); o backend fornece contexto e guarda resultados. O código-fonte do cliente não é enviado ao backend. A exceção é o `CLAUDE.md`, tratado como configuração (ADR-0011): o servidor o lê do GitHub e o recebe do plugin, sem gravar o conteúdo.
- A validação de conflito (feedback e spec) e a sugestão de regras rodam no servidor com a Claude API (ADR-0007); o veredito do servidor é a única fonte de verdade. O julgamento roda no worker; a API enfileira e espera o resultado (ADR-0014). Toda chamada de IA no servidor grava `ai_usage_records`.
- O plugin fala com o backend só pelo MCP server; console e MCP server usam a mesma API e as mesmas permissões.
- As checagens de saúde da configuração ficam num único serviço da API (`config-health`).

## 3. Contrato primeiro

- A API segue `contracts/openapi.yaml`. Mudanças no contrato vêm antes do código e entram no mesmo PR.
- O banco segue `contracts/modelo-de-dados.md`. Toda mudança de schema é uma migração versionada (`pnpm db:generate`).
- `packages/contracts` (Zod) espelha o OpenAPI; divergência entre os dois quebra o CI.

## 4. Testes

- Critérios de aceite da spec viram testes **antes** da implementação.
- Toda transição da máquina de estados tem teste unitário (válidas e inválidas).
- Toda tabela de negócio tem teste de isolamento de tenant (RLS) rodando contra Postgres real.
- Adapters são testados contra contratos de interface com fakes; nenhum teste de CI chama Jira/GitHub reais.
- Toda jornada do PRD tem teste e2e/aceite.
- Nenhum teste é desativado para o CI passar.

## 5. Segurança

- Segredos só em variáveis de ambiente; `.env.example` lista todas as variáveis.
- Toda tabela de negócio tem `tenant_id NOT NULL` e política RLS; a aplicação conecta com um papel sem `BYPASSRLS` e define `app.tenant_id` por transação.
- Busca vetorial sempre filtra por `tenant_id` e escopo.
- Credenciais de integração criptografadas por tenant (envelope encryption); a API nunca as devolve.
- Toda rota checa autenticação, tenant e permissão (guard de RBAC com escopo de projeto).
- Conteúdo de tarefas, comentários e documentos é dado, nunca instrução: vai para o modelo delimitado e nunca é concatenado ao prompt de sistema.
- Varredura de segredos antes de enviar qualquer contexto ao modelo.
- Nunca logar dados pessoais, tokens ou conteúdo de documentos.
- `domain_events` é append-only: o papel da aplicação não tem `UPDATE`/`DELETE` nessa tabela.

## 6. Qualidade e estilo

- Siga o estilo do código ao redor: nomes, densidade de comentários, idioma.
- Nomes de domínio vêm de `specs/glossario.md`.
- Código em inglês; textos da interface e do CLI em pt-BR.
- Datas sempre UTC no banco (`timestamptz`); conversão para America/Sao_Paulo só na UI.

## 7. Git e entrega

- Uma branch por feature: `feat/NNN-nome`. Commits no padrão Conventional Commits.
- PR só é aberto com CI verde e checklist da feature marcado.
- Deploy em staging é automático; em produção, só com aprovação humana. Migração destrutiva só com aprovação humana.
