# ADR-0001 — Escolha da stack

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

Quatro peças precisam compartilhar tipos e contratos: plugin do Claude Code, MCP server, API multi-tenant e console web. Requisitos que mais pesam: isolamento por tenant desde o primeiro commit (RLS), busca vetorial (RAG) por tenant, RBAC com escopo de projeto, filas para ingestão, sincronização e webhooks, e integrações atrás de adapters. O documento de visão sugere TypeScript em tudo.

## Opções consideradas

| Opção | Prós | Contras | Custo mensal estimado |
|---|---|---|---|
| A — TS + NestJS + Next.js + Postgres/pgvector + Drizzle + Redis/BullMQ | Tipos compartilhados ponta a ponta; módulos e guards do Nest servem aos domínios e ao RBAC; Drizzle fica perto do SQL (policies RLS, `set_config` por transação) e suporta pgvector; um banco só para dados e vetores | Nest tem mais cerimônia; RLS exige disciplina na gestão de conexões | ≈ US$ 350/mês na AWS sa-east-1 (staging + produção pequenos, ADR-0006) |
| B — TS + Fastify + Next.js + Postgres/pgvector + Prisma | Fastify mais leve; Prisma com DX madura | RBAC, módulos e DI feitos à mão; pgvector como tipo `Unsupported` no Prisma; RLS por transação menos natural | semelhante à A |
| C — TS + Next.js full-stack (route handlers) + Postgres + vector store separado | Menos peças no início | Mistura console e API; MCP server e workers ficam deslocados; dois armazenamentos para isolar por tenant | um pouco menor (menos serviços), mais um vector store pago |

## Decisão

Escolhemos a **opção A**: TypeScript em tudo, monorepo com pnpm workspaces + Turborepo, NestJS na API, Next.js no console, PostgreSQL 16 com RLS e pgvector, Drizzle ORM (só em `packages/db`), Redis + BullMQ para filas, armazenamento S3 compatível, SDK oficial de MCP em TypeScript, Zod para schemas compartilhados, Vitest + Playwright para testes. Autenticação em ADR-0005.

A tabela final está na seção 1 de `specs/constitution.md`.

## Consequências

- **Positivas:** um só idioma e um só conjunto de tipos; tenancy e vetores no mesmo banco no MVP; RBAC via guards; migrações versionadas com drizzle-kit.
- **Negativas / riscos aceitos:** pgvector no mesmo Postgres pode virar gargalo com muitos tenants (rever ao passar do volume do primeiro ano); RLS exige que todo acesso passe pelo cliente de `packages/db` que define `app.tenant_id`.
- **O que precisaria acontecer para revermos:** latência de busca vetorial fora do RNF, ou necessidade de residência de dados por tenant.
