# Visão do produto

> Uma página. Se passar disso, o escopo está grande demais para o MVP.
> Fonte: "Issue-Pilot — Visão do Projeto" (2026-12-01, Luigi).

## O problema

- Tarefas chegam incompletas ou ambíguas, e o dev gasta tempo descobrindo regras de negócio e padrões da empresa.
- Ferramentas de IA para código não conhecem compliance, arquitetura e regras internas de cada empresa, e geram código que fere essas regras.
- Não há rastreabilidade entre o que o PO pediu, o que foi planejado, o que foi implementado e quem aprovou cada etapa.
- Correções pedidas na revisão costumam obrigar a IA a refazer tudo do zero.

Hoje cada dev resolve isso com conversas avulsas com o PO, leitura manual de documentos internos e prompts improvisados, sem trilha de auditoria e sem garantia de que as regras da empresa foram respeitadas.

## Para quem

Empresas (B2B) com time de produto e engenharia que usam um issue tracker (Jira no MVP) e um Git hospedado (GitHub no MVP), e que têm regras de compliance, arquitetura e negócio que precisam ser aplicadas em toda entrega. Dentro de cada empresa, cinco papéis no MVP: Tenant Admin, Tech Lead, PO/PM, Developer e Auditor.

## A proposta

Issue-Pilot é uma plataforma B2B multi-tenant que orquestra de ponta a ponta o ciclo de uma entrega, da tarefa criada pelo PO até o PR mergeado, usando Spec-Driven Development e IA. O dev atua como revisor em três checkpoints (plano, implementação e PR), não como digitador de código.

## Por que agora / por que nós

Agentes de código (Claude Code com plugins, subagentes, skills, hooks e MCP) já executam tarefas inteiras, mas não conhecem o contexto de cada empresa. O Issue-Pilot fornece esse contexto (regras, conhecimento, perfil, `CLAUDE.md`), impõe checkpoints humanos e registra tudo.

## Como saberemos que deu certo

Medidas a partir de `domain_events`, 3 meses após o lançamento previsto (jun/2027).

| Métrica | Meta | Prazo |
|---|---|---|
| Tenants piloto com tarefas chegando a `done` pela pipeline | ≥ 3 | set/2027 |
| % de tarefas que entram em `ready` e chegam a `done` | ≥ 60% | set/2027 |
| Lead time de `ready` até `pr_draft` (mediana) | ≤ 2 dias úteis | set/2027 |
| Tarefas devolvidas ao PO por Definition of Ready incompleta (após o 1º mês do tenant) | ≤ 20% | set/2027 |
| Specs aprovadas no CP1 com no máximo 2 rodadas de feedback | ≥ 70% | set/2027 |

## O que o MVP faz (no máximo 5 itens)

1. Pipeline completa pelo plugin do Claude Code (`login`, `doc`, `list`, `show`, `spec`, `feedback`, `approve`, `dev`, `pr`, `status`) com 3 checkpoints humanos e quality gates.
2. Contexto da empresa aplicado em toda spec e implementação: regras estruturadas, RAG básico (PDF e Markdown) e `CLAUDE.md` obrigatório por repositório, com validação de conflito de todo feedback.
3. Sincronização de status com o Jira em cada transição e abertura de PR draft no GitHub.
4. Console web sem código para configurar tenant, usuários, integrações, mapeamento de status, templates, regras, base de conhecimento e projetos, e para consultar a auditoria.
5. Multi-tenant com Postgres RLS desde o primeiro commit, 5 papéis base (RBAC) e log de eventos append-only.

## Fora de escopo (o MVP NÃO faz)

- Analytics, dashboards e exportação de relatórios (e o papel Gestão). O MVP só registra os eventos que vão alimentá-los.
- Issue trackers além do Jira (ClickUp, Linear, Azure Boards, GitHub Issues) e Git além do GitHub (GitLab, Bitbucket, Azure Repos).
- Papéis customizados.
- SSO/SAML, SCIM e residência de dados.
- Billing.
- Conectores de conhecimento (Confluence, Notion, Google Drive) e formatos DOCX/TXT na base de conhecimento.
- Execução server-side dos agentes de spec e de código (sandbox na nuvem).
- Agente `code-quality`.
- Telas de Pipeline e Analytics no console.

## Restrições conhecidas

- **Prazo:** MVP em ~6 meses (lançamento previsto para jun/2027).
- **Orçamento mensal:** até US$ 500 (≈ US$ 350 de infraestrutura AWS + ≈ US$ 150 de APIs: Claude API, Voyage AI, WorkOS).
- **Equipe:** só Luigi + IA (uma feature a cada ~1,5 semana).
- **Hospedagem:** AWS sa-east-1 (dados no Brasil).
- **Obrigações legais:** LGPD (dados pessoais mínimos, exclusão de dados por tenant, retenção configurável). Trilha de auditoria imutável para compliance dos clientes.
