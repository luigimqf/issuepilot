# Plano técnico — Feature 015

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-20, com P1 a P9 aprovadas no mesmo dia).
> Revisado por você antes das tarefas.

## Resumo da abordagem

A feature só lê. A API ganha o módulo `audit` com duas rotas: a lista paginada com filtros (`GET /audit-events`) e o detalhe de um evento (`GET /audit-events/{eventId}`, P2), que junta ao evento o que ele cita por id (feedback, conflito, override, mudança de escopo, gate, regras). Quem pode ver o quê é uma função pura do domínio, a partir das permissões efetivas (P4). Os tipos de evento passam a ter um catálogo único, com rótulo em pt-BR (P7). O console ganha a tela **Auditoria**, com filtros e página na query e o detalhe num painel, sem nenhuma server action. Não há tabela nova: uma migração cria dois índices em `domain_events`. Três serviços que gravam eventos de projeto passam a preencher a coluna `project_id` (P4a). Worker, MCP server, plugin e integrações não mudam.

## Mudanças de contrato (entram antes do código)

### `contracts/openapi.yaml`

1. `GET /audit-events`, parâmetros:
   - `order` novo (`asc` ou `desc`). Sem ele: `asc` quando há `issueKey`, `desc` nos outros casos (P5).
   - `actorId`: id de usuário (casa com `actor_id` **ou** `on_behalf_of_user_id`, P8) ou nome de agente.
   - `eventType`: um valor do catálogo; fora dele → 400.
   - `from` inclusivo, `to` exclusivo; `from` depois de `to` → 400.
   - `issueKey` que não existe ou fica fora do escopo de quem consulta → lista vazia (a tela mostra o texto de vazio).
   - `projectId` fora do escopo → 404, como nas outras rotas.
   - respostas novas: 400 e 404.
   - descrição com a regra de escopo (P4) e `x-permission: audit.read` em qualquer escopo.
2. `GET /audit-events/{eventId}` (nova, `getAuditEvent`, `audit.read`): 200 com `AuditEventDetail`; 404 para evento inexistente ou fora do escopo; 401 e 403.
3. Schema `DomainEvent` ganha:
   - `onBehalfOf` (`{ id, name }` ou nulo): quem executou o agente;
   - `citedRules` (`[{ ruleId, ruleVersionId, title, version }]`): alimenta a coluna "Regra citada";
   - `actorName` passa a ter descrição: nome atual do usuário; nulo para agente, sistema e webhook.
4. Schema `AuditEventDetail` (novo, com as propriedades por extenso, por causa do helper de paridade): as de `DomainEvent`, mais
   - `issue` (`{ key, externalUrl }` ou nulo), para o link do Jira (P3);
   - `rules` (`[{ ruleVersionId, title, version, severity, text }]`), o texto daquela versão (P3);
   - `documents` (`[{ documentVersionId, title, version }]`);
   - `feedback` (ou nulo): texto, checkpoint, resultado, origem, login e link do revisor, justificativa do `--justify`, critérios afetados e `conflicts` (regra ou documento, versão e explicação);
   - `override` (ou nulo): justificativa, explicação, situação, quem pediu, quem decidiu e a nota da decisão;
   - `scopeChange` (ou nulo): situação, quem decidiu e a nota;
   - `gateRun` (ou nulo): agente, resultado, ciclo, iteração, commit, resumo e achados.
5. Schema `FirstStepId`: valor novo `review_audit` (P9).

### `contracts/modelo-de-dados.md`

1. `DomainEvent`: os dez tipos que faltam na lista (`tenant.created`, `tenant.status_changed`, `invitation.created`, `invitation.revoked`, `invitation.accepted`, `role.unassigned`, `user.deactivated`, `user.reactivated`, `integration.status_changed`, `status_mapping.updated`).
2. `DomainEvent`: `project.*`, `repository.linked`, `repository.unlinked` e `repository.claude_md_checked` passam a gravar `project_id`; nas linhas anteriores à 015 o projeto está só em `payload.projectId`.
3. `DomainEvent` › Índices: `(tenant_id, project_id, occurred_at)` e `(tenant_id, actor_id, occurred_at)`.
4. `DomainEvent` › Quem pode ler: a regra de escopo de P4 por extenso.
5. `DomainEvent`: nota de que retenção de 5 anos e anonimização ainda não têm rotina (P6).
6. `User.first_steps_acknowledged`: aceita `review_audit` (sem migração, é `text[]`).

### Outros documentos, na mesma fase

- `specs/features/015-console-auditoria/spec.md`: tabela completa de rótulos (abaixo), textos de ator, texto do passo do Auditor, rota do detalhe em "Endpoints", decisões P1 a P9.
- `specs/product.md`: RF-025 (cenário "Developer sem acesso" passa a dizer API 403 e menu sem o item) e RF-030 (passo do Auditor).
- `specs/features/016-conta-jira-primeiros-passos/spec.md`: linha nova na tabela de passos, apontando para a 015.
- `specs/adr/0019-leitura-da-auditoria.md` (novo; ver "Riscos e decisões").
- `docs/checklist-lancamento.md`: anonimização de usuário e expurgo de eventos com mais de 5 anos (P6).

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contracts (Zod) | Schemas da lista e do detalhe; catálogo `AUDIT_EVENT_TYPES` com `AUDIT_EVENT_LABELS`; textos da tela (`AUDIT_MESSAGES`); `review_audit` nos primeiros passos | `packages/contracts/src/audit.ts` (novo), `first-steps.ts`, `index.ts`; testes `audit-parity.test.ts` e `audit-spec-texts.test.ts` |
| Domain | Catálogo dos tipos de evento (`DOMAIN_EVENT_TYPES`, união fechada no lugar de `string & {}`); `auditVisibility(permissions)` (tudo, ou projetos + regras do tenant); lista dos tipos de projeto gravados só no payload; passo `review_audit` | `packages/domain/src/events/catalog.ts` e `audit-visibility.ts` (novos), `events/domain-event.ts`, `workflow/events.ts`, `identity/first-steps.ts` |
| Banco (migração) | `0023_audit_indexes`: dois índices em `domain_events`, com down. Sem tabela nova, sem mudança de RLS | `packages/db/src/schema/events.ts`, `migrations/0023_audit_indexes.sql`, `migrations/down/0023_audit_indexes.sql` |
| Banco (repositório) | `listAuditEvents` (filtros, visibilidade, ordem, página e total, com a chave da tarefa) e `findAuditEvent`; `AppendEventInput.eventType` tipado pelo catálogo; leituras por id que faltarem para o detalhe (versões de regra com título, `gate_run` do evento) | `packages/db/src/repositories/events.ts`, `rules.ts`, `gate-runs.ts`, `packages/db/src/events.ts` |
| Integrations | Nada | — |
| API | Módulo `audit`: controller (valida a query com Zod, `@RequirePermission("audit.read", { anyScope: true })`), service (visibilidade, filtros, montagem do detalhe) e presenter. P4a: `projects.service.ts`, `repositories.service.ts` e `claude-md-check.service.ts` passam `projectId` ao `appendEvent`. Primeiros passos: rótulo e validação do passo novo | `apps/api/src/modules/audit/{audit.controller,audit.service,presenter}.ts`, `audit.module.ts`; `modules/projects/*`; `modules/identity` (first-steps) |
| Worker | Nada | — |
| Web | Tela `/auditoria`: página (servidor) lê a query `?tarefa=&projeto=&ator=&tipo=&de=&ate=&pagina=&evento=`, tela (cliente) com filtros, tabela, paginação e painel do detalhe; opções compartilhadas sem `"use client"`; item no menu (`audit.read`, `anyScope`, ícone novo `history`); `formatDateTime` com segundos para a linha do tempo; passo novo no bloco Primeiros passos | `apps/web/app/(console)/auditoria/{page.tsx,audit-screen.tsx,audit-options.ts,event-detail.tsx,audit-loader.ts}`, `lib/menu.ts`, `lib/dates.ts`, `components/app-shell`, `inicio/first-steps-options.ts` |
| Design | Mockup `design/telas/auditoria.html` (primeira tarefa do frontend, com parada para aprovação, P1) e o passo novo em `design/telas/inicio.html`; `design/README.md` | `design/` |
| Infra / configuração | Nenhuma. Sem variável nova no `.env.example` | — |

Fronteiras de import: o ORM fica em `packages/db`; a regra de visibilidade é pura, no domínio; a API só repassa a transação (`withTenant`) aos repositórios; o console não importa `@issue-pilot/db` nem `@issue-pilot/ai`; `packages/contracts` não depende do domínio (por isso o catálogo existe nos dois lados, com teste de paridade em `catalog-parity.test.ts`).

## Regras que o plano fixa

- **Visibilidade (P4).** Com `audit.read` no tenant inteiro: todos os eventos. Com `audit.read` só em projetos: eventos com `project_id` nesses projetos; eventos `project.*` e `repository.linked/unlinked/claude_md_checked` antigos cujo `payload.projectId` é um desses projetos; e eventos `rule.*` sem projeto. Nada mais.
- **Período.** A tela manda `de` e `ate` como dias; o console converte para instantes no fuso America/Sao_Paulo (`ate` vira o começo do dia seguinte) e a API só recebe UTC.
- **Ator na tela.** Usuário: o nome atual. Agente: "Agente: {nome} (executado por {pessoa})". `system`: "Sistema". `webhook`: "GitHub" ou "Jira". `feedback.submitted` e `pull_request.review_submitted` do revisor: "Revisor {login} (GitHub)".
- **Detalhe.** Sempre mostra o payload em linhas rótulo/valor (chaves conhecidas com rótulo em pt-BR; as demais com o nome da chave). Os blocos extras aparecem conforme o tipo: feedback, override, mudança de escopo, gate, regras citadas.
- **Somente leitura.** A pasta da tela não tem `actions.ts`; um teste confere que a tela não tem botão de alteração nem formulário com `POST`.
- **Sem `audit.read`.** A API responde 403 `FORBIDDEN`; o menu não mostra o item; pelo endereço, a tela volta ao Início (como Aprovações pendentes).

## Textos novos para aprovar (entram na spec antes do código)

### Rótulos dos eventos (P7)

- `tenant.created`: Empresa criada
- `tenant.status_changed`: Situação da empresa alterada
- `tenant.settings_updated`: Configurações da pipeline alteradas
- `invitation.created`: Convite enviado
- `invitation.revoked`: Convite revogado
- `invitation.accepted`: Convite aceito
- `role.assigned`: Papel atribuído
- `role.unassigned`: Papel removido
- `user.deactivated`: Usuário desativado
- `user.reactivated`: Usuário reativado
- `user.issue_tracker_account_linked`: Conta do Jira vinculada
- `user.issue_tracker_account_unlinked`: Conta do Jira desvinculada
- `user.issue_tracker_account_updated` (só histórico): Conta do Jira informada
- `cli_token.issued`: Dispositivo conectado
- `cli_token.revoked`: Dispositivo revogado
- `integration.connected`: Integração conectada
- `integration.disconnected`: Integração desconectada
- `integration.status_changed`: Situação da integração alterada
- `status_mapping.updated`: Mapeamento de status alterado
- `project.created`: Projeto criado
- `project.updated`: Projeto alterado
- `project.archived`: Projeto arquivado
- `project.unarchived`: Projeto reativado
- `repository.linked`: Repositório vinculado
- `repository.unlinked`: Repositório desvinculado
- `repository.claude_md_checked`: CLAUDE.md verificado
- `company_profile.updated`: Perfil da empresa alterado
- `project_profile.updated`: Perfil do projeto alterado
- `repository_profile.updated`: Perfil do repositório alterado
- `repository_profile.removed`: Perfil do repositório removido
- `issue_template.created`: Template de tarefa criado
- `issue_template.updated`: Template de tarefa alterado
- `issue_template.deleted`: Template de tarefa excluído
- `rule.version_created`: Regra alterada
- `rule.approved`: Regra aprovada
- `rule.rejected`: Regra sugerida recusada
- `rule.archived`: Regra arquivada
- `knowledge.document_uploaded`: Documento enviado
- `knowledge.document_indexed`: Documento indexado
- `knowledge.document_ingestion_failed`: Indexação do documento falhou
- `knowledge.document_archived`: Documento arquivado
- `issue.imported`: Tarefa importada
- `issue.intake_skipped`: Tarefa não importada
- `issue.dor_validated`: Definition of Ready validada
- `issue.opt_in_label_removed`: Label issue-pilot removida
- `issue.transitioned`: Estado alterado
- `issue.external_synced`: Status sincronizado com o Jira
- `issue.external_sync_failed`: Sincronização com o Jira falhou
- `issue.external_change_detected`: Alteração detectada no Jira
- `issue.comment_requested`: Comentário pedido
- `issue.comment_posted`: Comentário publicado
- `issue.comment_failed`: Comentário não publicado
- `spec.version_created`: Spec gerada
- `checkpoint.approved`: Checkpoint aprovado
- `feedback.submitted`: Feedback enviado
- `override.requested`: Override pedido
- `override.decided`: Override decidido
- `scope_change.decided`: Mudança de escopo decidida
- `plan_task.completed`: Tarefa do plano concluída
- `plan_task.reverted`: Tarefa do plano revertida
- `gate.recorded`: Gate registrado
- `pull_request.opened`: PR aberto
- `pull_request.reused`: PR reaproveitado
- `pull_request.ready_for_review`: PR pronto para revisão
- `pull_request.review_submitted`: Revisão do PR recebida
- `pull_request.merged`: PR mergeado
- `pull_request.closed`: PR fechado sem merge
- `pull_request.reopened`: PR reaberto

### Outros textos

- Atores: "Sistema" · "GitHub" · "Jira" · "Revisor {login} (GitHub)".
- Célula sem valor (tarefa, versão da spec, regra): "—".
- Falha ao carregar: "Não foi possível carregar a auditoria. Tente de novo."
- Primeiros passos (P9): "Conhecer a Auditoria", com o link "Abrir Auditoria".
- Títulos e rótulos do painel do detalhe: vêm com o mockup, para aprovação junto com ele.

## Pendências herdadas e como cada uma é atendida

- **001** ("Tela de Auditoria (feature 015)"; `domain_events` append-only): a tela nasce aqui. A imutabilidade já é do banco; a Fase A confere que o cenário "Evento é imutável" do PRD tem teste em `packages/db/tests` e o acrescenta se faltar.
- **007** (`cli_token.issued`/`revoked`, com `reason`): rótulos no catálogo; o detalhe mostra `reason` e o dono do token pelo nome.
- **012** (eventos só com ids; texto em `feedbacks`, `overrides`, `scope_changes`): o detalhe lê pelo id do payload com `feedbacksRepo.findFeedback` e `findConflictTargets`; ator `system` no fechamento de pedidos irmãos e em `resolved_in_tracker` aparece como "Sistema", com o `reason`.
- **013** (`plan_task.*`, `gate.recorded`, `trigger: gates`): o detalhe de `gate.recorded` lê o resumo e os achados em `gate_runs` (agente, ciclo, iteração e commit do payload); o de `issue.transitioned` mostra `trigger` e `reason`.
- **014** (eventos de PR; revisor que não é usuário; três checkpoints): ator "Revisor {login} (GitHub)"; o texto da revisão vem de `feedbacks.body`; `checkpoint.approved` mostra qual checkpoint e, no da implementação, o commit.
- **016** (P4: "O Auditor não tem passo até a 015"): passo `review_audit` para quem tem `audit.read` em algum escopo.
- **Requisitos não funcionais** (retenção de 5 anos, anonimização): fora desta feature (P6), registradas no checklist de lançamento.

## Estratégia de testes

**Aceite** (`tests/acceptance/RF-025-auditoria.feature` com `steps/auditoria.steps.ts`; falham na Fase A):

- *Linha do tempo de uma tarefa*: "PAG-42" percorre o fluxo real com os helpers das features 011 a 014 (spec v1, feedback recusado, override aprovado, spec v2, CP1, gates, PR). O Auditor filtra por "PAG-42" e a tela mostra os eventos do mais antigo para o mais novo, com data e hora de São Paulo, ator, rótulo, versão da spec e regra citada.
- *Filtrar por tipo e período*: tipo "Override decidido" e os últimos 30 dias; só linhas desse tipo.
- *Detalhe do evento*: abre o "Feedback enviado" recusado e vê o texto do feedback, a regra com a versão e a explicação.
- *Ator agente*: evento gravado pelo `acceptance-verifier` aparece como "Agente: acceptance-verifier (executado por {dev})".
- *Sem resultados*: período sem eventos mostra o texto de vazio.
- *Escopo de projeto*: Tech Lead só de "Pagamentos" não vê eventos de outro projeto nem de usuários; vê os de regra do tenant.
- *Somente leitura*: a tela do Auditor não tem botão de alteração; o axe passa na lista e no painel.
- *Sem permissão*: Developer recebe 403 `FORBIDDEN` na API e não tem o item no menu.
- `RF-030-primeiros-passos.feature`: cenário do Auditor com o passo novo.

**API** (`apps/api/tests/audit.test.ts`):

- cada filtro sozinho e combinado; `order` e o padrão com e sem `issueKey`; paginação e `total`;
- `actorId` de pessoa traz o que o agente fez em nome dela;
- 400 para `eventType` fora do catálogo e `from` depois de `to`; 404 para projeto fora do escopo; lista vazia para tarefa fora do escopo;
- permissões: Auditor, Tenant Admin e Tech Lead leem; PO e Developer 403; token de CLI de Developer 403;
- escopo (P4): Tech Lead restrito, com evento de projeto novo (coluna) e antigo (só payload), regra do tenant e evento de usuário;
- isolamento: evento de outro tenant não aparece na lista nem abre no detalhe (404);
- detalhe por tipo: feedback recusado por regra e por documento, feedback do revisor, override pedido e decidido, mudança de escopo, gate, transição; evento fora do escopo → 404;
- P4a: `project.created`, `repository.linked` e `repository.claude_md_checked` gravam `project_id` (nos testes de `projects` e `repositories`);
- `catalog-parity.test.ts`: catálogo do domínio = catálogo de contracts; todo tipo tem rótulo;
- `first-steps.test.ts`: o passo novo.

**Banco** (`packages/db/tests`): `events-repo.test.ts` (filtros, visibilidade com as três fontes, ordem estável por `occurred_at, id`, total); migração 0023 aplicada e revertida num banco temporário; `isolation.test.ts` já cobre `domain_events` (sem tabela nova).

**Unidade**: `auditVisibility` (domínio); paridade Zod × OpenAPI das duas rotas (`audit-parity.test.ts`); textos contra a tabela da spec (`audit-spec-texts.test.ts`); `audit-options.test.ts` (query → filtros, dias de São Paulo → UTC, rótulo do ator); `menu.test.ts` (Admin, Tech Lead, Tech Lead restrito e Auditor veem; PO e Developer não); `firstStepsFor` com `audit.read`.

**Typecheck como teste**: com `eventType` fechado no catálogo, um tipo de evento novo sem rótulo deixa de compilar.

## Dependências novas

- Nenhuma.

## Riscos e decisões

- **ADR-0019, "Leitura da auditoria" (proponho escrever na Fase A).** Registra: `audit.read` dá acesso de leitura a textos que estão fora de `domain_events` (feedback, revisão do GitHub, justificativa, explicação, nota da decisão, resumo de gate); a regra de escopo de P4, com o uso do payload nas linhas antigas; o catálogo fechado de tipos de evento.
- **Fechar `eventType` no catálogo.** Hoje qualquer texto é aceito. Fechar o tipo pode exigir ajustes de tipagem em vários serviços (o `pull_request.${type}` do worker, por exemplo). Não muda o que é gravado. Se o ajuste ficar maior do que o esperado, paro e aviso.
- **Tipos antigos no banco local.** O banco pode ter tipos que nenhum código grava mais; `user.issue_tracker_account_updated` entra no catálogo como histórico. Outro que aparecer é mostrado com o próprio código (P7), sem erro.
- **Custo da lista.** `total` conta os eventos do filtro a cada página; com os dois índices novos e o corte por tenant, é aceitável no MVP. O filtro de ator combinado com `on_behalf_of_user_id` não usa índice próprio; fica dentro do corte por tenant e período. Se pesar, a saída é paginação por cursor, que muda o contrato: não faço sem perguntar.
- **Cenário da linha do tempo no aceite.** Depende de encadear os helpers de quatro features num cenário só (spec, feedback, override, gates, PR). É o cenário mais lento e o mais sujeito a intermitência; se o encadeamento não fechar, paro e proponho semear parte dos eventos.
- **Margens da spec que o plano fecha (dizem respeito só à forma):** nomes da query em português, como nas outras telas; detalhe aberto por `?evento=<id>`, que dá um endereço para compartilhar; `from` inclusivo e `to` exclusivo; tamanho de página padrão do contrato (20, máximo 100); período padrão e forma do filtro de período decididos no mockup (P1).
- **Rótulos com "Jira".** Quatro rótulos citam o Jira, como o resto do console faz hoje. O domínio continua sem conhecer o fornecedor; os rótulos ficam em `packages/contracts`.
- **`rule.version_created` = "Regra alterada"** também na criação (versão 1), seguindo o exemplo da spec. O detalhe mostra a versão.
- **Worker do compose.** A feature não cria job nem varredura e não chama IA; nenhum cuidado novo além de fechar a sessão com `pnpm test`.

### Acréscimos na execução (2026-12-21, aprovados por Luigi)

- `AuditEventDetail.people`: o nome dos usuários que o payload cita pelo id (`userId`, `requestedBy`, `decidedBy`, `approverId`).
- `GET /audit-events/actors` (`listAuditActors`, `audit.read`, mesma regra de escopo): id, nome e `active` de quem é ator ou executou um agente nos eventos que quem lê enxerga (roteiro manual: a pessoa desativada fica na lista, marcada). Motivo: `GET /users` exige `users.manage`, que Auditor e Tech Lead não têm (P10).
- O filtro "Tipo de evento" é um campo de busca sobre as opções (`event-type-filter.tsx`), com espera de 150 ms depois da digitação. Sem dependência nova: o componente é da própria tela.
- O detalhe reaproveita os schemas `Feedback`, `Override` e `ScopeChange` (nas versões `Audit*`, com as pessoas só com id e nome) e `GateRun`; `packages/db` tem a própria cópia da lista de tipos, com teste de paridade.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (módulo `audit` já previsto; ORM só em `packages/db`; regra pura no domínio)
- [x] Contrato atualizado antes do código (lista acima, na Fase A, com o ADR-0019 e os textos na spec)
- [x] Testes de aceite antes da implementação (RF-025 falhando na Fase A)
- [x] Sem segredos no código; nenhuma variável nova no `.env.example`
