# Features do MVP

Fatias verticais em ordem de implementação. Todas as decisões foram fechadas em 2026-12-01; nenhuma spec tem pergunta em aberto.

- **001, 002, 003 e 004:** concluídas.
- **005:** concluída em 2026-12-07.
- **006:** implementada em 2026-12-07; falta o roteiro manual com Voyage, Claude API e MinIO reais (T46).
- **007:** implementada em 2026-12-08, com o roteiro manual (WorkOS real e Claude Code) feito no mesmo dia.
- **008:** implementada em 2026-12-08, com o roteiro manual (Claude Code, GitHub e Claude API reais) feito em 2026-12-09.
- **009:** implementada em 2026-12-09 com o roteiro manual (Jira e GitHub reais) feito em 2026-12-10.
- **010:** implementada em 2026-12-10, com o roteiro manual (Jira e Claude Code reais) feito no mesmo dia.
- **012:** implementada em 2026-12-14, com o roteiro manual (Claude Code, Claude API e Jira reais) feito no mesmo dia.
- **016:** implementada em 2026-12-15 (nasceu do roteiro manual da 012; feita antes da 013); roteiro manual com o Jira real aprovado em 2026-12-16.
- **013:** implementada em 2026-12-17; roteiro manual aprovado no mesmo dia (achou o bug da mudança de escopo recusada, corrigido na Fase G).
- **014:** implementada em 2026-12-18; roteiro manual com o GitHub, o Jira e o Claude Code reais concluído e aprovado por Luigi em 2026-12-20 (T39).
- **015:** implementada em 2026-12-21, com o roteiro manual executado por Luigi no mesmo dia.

| # | Feature | Requisitos | Depende de | Entrega |
|---|---|---|---|---|
| 001 | [Multi-tenant, identidade e RBAC](001-tenancy-rbac/spec.md) | RF-001, RF-002, RF-003, RF-026 | esqueleto (P3) | RLS, login WorkOS, 5 papéis, convites, `domain_events` |
| 002 | [Integrações e mapeamento de status](002-integracoes/spec.md) | RF-005, RF-006 | 001 | adapters Jira/GitHub, credenciais criptografadas, mapeamento |
| 003 | [Projetos e repositórios](003-projetos-repositorios/spec.md) | RF-004 | 001, 002 | projetos, vínculo de repositórios, status do `CLAUDE.md` |
| 004 | [Perfis e templates de tarefa](004-perfil-empresa-templates/spec.md) | RF-007, RF-008 | 001, 003 | perfil da empresa, do projeto e do repositório, DoR/DoD, templates |
| 005 | [Regras](005-regras/spec.md) | RF-009 | 001, 003 | regras versionadas, sugeridas, efetivas por repositório |
| 006 | [Base de conhecimento](006-base-conhecimento/spec.md) | RF-010 | 001, 003 | upload, ingestão, busca vetorial com citação |
| 007 | [Login do CLI, MCP server e plugin](007-login-cli-mcp/spec.md) | RF-011 | 001, 003 | device flow, tokens de CLI, MCP server, esqueleto do plugin |
| 008 | [Saúde da configuração e onboarding](008-saude-configuracao/spec.md) | RF-012, RF-013 | 002–007 | serviço `config-health`, `/issue-pilot:doc`, `CLAUDE.md` assistido, onboarding |
| 009 | [Máquina de estados e sincronização](009-workflow-sync/spec.md) | RF-014 | 001, 002 | 12 estados, tabela `issues`, eventos, sync com Jira, webhooks, `transition_issue` e `add_issue_comment` |
| 010 | [Entrada na pipeline, DoR e consulta](010-listagem-dor/spec.md) | RF-015, RF-016 | 004, 007, 009 | entrada pelo webhook e pelo `list` (worker, ADR-0013), DoR, `list_issues`/`get_issue`/`get_issue_status`, `list`/`show`/`status` |
| 011 | [Spec e checkpoint 1](011-spec-checkpoint1/spec.md) | RF-017 | 005, 006, 008, 010 | contexto da spec e validação de conflito pelo worker (ADR-0014), `specs`/`spec_versions`/`plan_tasks`, `get_issue_context`/`check_rule_conflict`/`save_spec`/`approve_checkpoint`/`restore_spec`, `spec-writer`, `rule-guardian`, `spec` e `approve` (CP1) |
| 012 | [Feedback, conflito e override](012-feedback-conflito/spec.md) | RF-018, RF-019, RF-020 | 011 | julgamento do feedback pelo worker (regras, base de conhecimento e critérios de aceite), `feedbacks`/`overrides`/`scope_changes`, `submit_feedback`/`request_override`, `save_spec` com `feedbackId` (ADR-0015), `feedback` (com `--justify`, `--request-override` e `--apply`), tela Aprovações pendentes |
| 013 | [Implementação e quality gates](013-implementacao-gates/spec.md) | RF-021, RF-022 | 011, 012 | `dev`, agentes de gate, loop e escalada, CP2 |
| 014 | [PR, checkpoint 3 e merge](014-pr-revisao/spec.md) | RF-023, RF-024 | 013 | aprovação do CP2 e PR draft em dois passos (ADR-0018), `pull_requests`, `get_pull_request_context`/`open_pull_request`, `pr-writer`, `pr`, CP3, eventos de PR no worker, feedback do revisor aplicado pelo `dev` |
| 015 | [Auditoria](015-console-auditoria/spec.md) | RF-025 | 001 (eventos de todas) | leitura da trilha com escopo por projeto (ADR-0019), catálogo de tipos de evento com rótulo, `GET /audit-events` com filtros, `/{eventId}` (detalhe resolvido) e `/actors`, tela Auditoria (filtros, linha do tempo da tarefa, painel do detalhe), passo "Conhecer a Auditoria" |
| 016 | [Contas vinculadas e primeiros passos](016-conta-jira-primeiros-passos/spec.md) | RF-029, RF-030 | 001, 002, 007, 008, 010 | tela Minha conta, vínculo da conta do Jira pelo próprio usuário (login na Atlassian), fim do campo do Admin, primeiros passos por permissão no Início. **Ordem:** depois da 012 e antes da 013 |

**Fora do MVP:** RF-027 (analytics), RF-028 (`code-quality`).

## Como seguir

Roteiro completo, com marcos e acompanhamento: [`docs/roadmap.md`](../../docs/roadmap.md).

1. Rode o prompt **P3** (`PROMPTS.md`) para criar o esqueleto (golden path): monorepo, docker compose, lint, typecheck, testes, CI verde.
2. Rode o **P4d** na feature 001 (`tasks.md` já existe).
3. Para cada feature seguinte: aprove a spec → P4b (plano) → P4c (tarefas) → P4d (execução) → P4e (revisão independente).
