# Plano técnico — Feature 012

> Escrito pelo agente a partir de `spec.md` (aprovada por Luigi em 2026-12-14, com as decisões P1 a P9 do mesmo dia). Plano aprovado por Luigi em 2026-12-14.

## Resumo da abordagem

O feedback é julgado no servidor e aplicado pelo Claude Code do dev. São três peças:

1. **Julgamento (worker).** `POST /issues/{key}/feedback` enfileira o mesmo job `rule_conflict.check` da 011 (fila `conflicts`, ADR-0014) com `subject: feedback` e espera. Para feedback, o motor `checkRuleConflict` (`packages/rules`) passa a comparar o texto com três coisas: as regras ativas efetivas do repositório, os trechos mais próximos da base de conhecimento e os critérios de aceite da versão atual da spec. Um juiz novo (`packages/ai`, prompt próprio) devolve os conflitos com regra, os conflitos com documento e a mudança de escopo.
2. **Registro (API).** Com o veredito, uma transação com a tarefa travada grava o `Feedback` com o resultado e o evento `feedback.submitted`, e faz o que o resultado pede:
   - `rejected_conflict`: nada mais (regra blocker, documento, ou regra warning sem `--justify`);
   - `scope_change`: cria o `ScopeChange`, leva a tarefa a `needs_info` e comenta para o PO;
   - `accepted`: comenta no Jira; no CP1 faz `spec_review → spec_generating`; no CP2 não transiciona (P4).
   A precedência é conflito, depois mudança de escopo, depois aceito.
3. **Aplicação (plugin + `save_spec`).** A versão nova é sempre escrita pelo `spec-writer` e salva pelo `save_spec` da 011 com `feedbackId` (P3). O `save_spec` passa a conferir o feedback, a aceitar `impl_review` para feedback do CP2 (com `impl_review → implementing` na mesma transação, P4), a desconsiderar as regras com override aprovado (P5) e a gravar `feedbacks.resulting_spec_version`. O contexto ganha `pendingFeedback`: os feedbacks liberados que ainda não viraram versão.

Override e mudança de escopo são decididos no console, na tela nova **Aprovações pendentes**. A decisão nunca escreve spec: ela libera (ou não) o feedback, e o dev aplica com `/issue-pilot:feedback --id <key> --apply` (override) ou com o próximo `/issue-pilot:spec` (mudança de escopo aprovada, com a tarefa de volta a `ready`).

A edição no Jira que faz a DoR passar continua sendo da entrada da 010 (worker), que passa a marcar a mudança pendente como `resolved_in_tracker` na mesma transação.

Nenhum job novo é agendado nem varre o banco: tudo nasce de pedido do dev ou de decisão no console.

## Mudanças de contrato (entram antes do código, na Fase A)

### `contracts/openapi.yaml`

1. `POST /rule-conflict-checks` (`checkRuleConflict`): descrição atualizada. Com `subject: feedback`, o julgamento inclui os trechos da base de conhecimento e os ACs da spec atual, e `scopeChange` passa a ser preenchido; com `subject: spec`, continua só contra regras (P7). `verdict: conflict` também quando há conflito com documento.
2. `RuleConflict` (P7):
   - campo novo `source` (`rule` | `document`), obrigatório;
   - `ruleVersionId`, `ruleTitle` e `ruleVersion` passam a aceitar nulo (nulos em `document`);
   - campo novo `document` (nulo em `rule`): `documentId`, `documentVersionId`, `title`, `version`;
   - `severity` em `document` é sempre `blocker`.
3. `RuleConflictCheck.scopeChange`: `detected`, `affectedAcceptanceCriteria` e `explanation` passam a obrigatórios.
4. `FeedbackInput`: campo novo `repositoryId` (uuid, obrigatório; o repositório local do dev, como na 011). `body` com a regra de não ser só espaços.
5. `POST /issues/{issueKey}/feedback` (`submitFeedback`):
   - descrição com o fluxo, a precedência dos resultados, o CP1 e o CP2 (P4), o comentário (P2) e o limite por usuário compartilhado com a validação de conflito;
   - parâmetro `AgentHeader`;
   - 400 com "Escreva o feedback entre aspas." para texto vazio;
   - 409 `INVALID_TRANSITION` com "Feedback só pode ser enviado nos estados spec_review ou impl_review."; 409 `CONFLICT` para repositório de outro projeto e para tarefa sem spec;
   - respostas novas: 429 e 503.
6. `Feedback`:
   - campos novos `warningJustification` (nulo ou texto), `overrides` (lista de `Override`), `pendingApplication` (booleano: liberado e ainda sem versão);
   - `conflicts` no formato novo de `RuleConflict`;
   - `scopeChange` e `resultingSpecVersion` passam a obrigatórios (aceitam nulo).
7. `GET /issues/{issueKey}/feedback` (`listFeedback`): descrição do acesso (mesma regra do `getIssue`), do mais novo para o mais antigo; `data` obrigatório.
8. `POST /feedback/{feedbackId}/overrides` (`requestOverride`, P6):
   - o corpo perde `ruleVersionId` e fica só com `justification`;
   - a resposta 201 passa a `{ data: Override[] }` (um pedido por regra ou documento bloqueante);
   - 409: feedback que não é `rejected_conflict`, recusado só por regra warning, com pedido já feito, de outro autor, ou com a tarefa fora do checkpoint.
9. `Override`:
   - `ruleVersionId` aceita nulo; campos novos `ruleVersion`, `document` (como em `RuleConflict`), `explanation`, `feedbackBody`, `checkpoint`, `projectId`;
   - `issueKey` e `ruleTitle` (nulo em documento) passam a obrigatórios.
10. `GET /overrides` (`listOverrides`) e `GET /scope-changes` (`listScopeChanges`): só os dos projetos em que o usuário tem a permissão; do mais antigo para o mais novo; no máximo 200; `data` obrigatório. A permissão é conferida por escopo (`anyScope` no guard, escopo exato no service).
11. `POST /overrides/{overrideId}/decision` (`decideOverride`): descrição com P3, P6 e P9; 409 com "Quem pediu o override não pode aprová-lo.", com o texto de P9 e para pedido já decidido; 400 de validação.
12. `POST /scope-changes/{scopeChangeId}/decision` (`decideScopeChange`): descrição com P8; 409 para mudança já decidida; 400 de validação.
13. `ScopeChange`: campos novos `checkpoint` e `projectId`; `feedbackBody`, `decidedBy`, `decidedAt` e `note` passam a obrigatórios (aceitam nulo, menos `feedbackBody`).
14. `IssueContext`: campo novo obrigatório `pendingFeedback` (lista): `id`, `checkpoint`, `body`, `origin` (`accepted`, `overridden` ou `scope_change_approved`), `warningJustification`, `overriddenRules` (título e versão). O texto passa pela varredura de segredos e é dado, não instrução.
15. `POST /issues/{issueKey}/spec/versions` (`saveSpecVersion`):
    - descrição: com `feedbackId`, o feedback precisa ser da tarefa, estar liberado e sem versão (409 `CONFLICT` se não); estado aceito `impl_review` para feedback do CP2, com `impl_review → implementing` (P4); regras com override aprovado saem do 422 (P5);
    - sem `feedbackId`, tudo como na 011.
16. `POST /issues/{issueKey}/transitions` (`transitionIssue`): `impl_review → implementing`, `spec_review → needs_info`, `impl_review → needs_info` e `needs_info → ready` só pelas rotas próprias (403 na rota genérica; as três últimas já eram recusadas por serem do sistema).
17. `IssueDetail.feedback`: sai o "vazio até a feature 012". `IssueStatus.notices`: descrição com os avisos novos (override pendente, aprovado e negado; mudança de escopo pendente, aprovada e recusada).

### `contracts/modelo-de-dados.md`

1. `feedbacks`:
   - colunas novas: `repository_id` (uuid, obrigatório, sem FK, como `spec_versions.repository_id`) e `scope_verdict` (jsonb, nulo: ACs e explicação quando o juiz viu mudança de escopo num feedback recusado por conflito; usado se o override for aprovado);
   - `conflicts` no formato novo (regra ou documento);
   - índice `(tenant_id, issue_id, created_at)`;
   - o `app_user` não tem `DELETE`; `UPDATE` só muda `outcome`, `resulting_spec_version` e `external_comment_id`.
2. `overrides`:
   - `rule_version_id` passa a opcional; coluna nova `document_version_id` (FK `knowledge_document_versions`); check de exatamente um dos dois;
   - coluna nova `explanation` (text; a do conflito, para a tela);
   - únicos `(tenant_id, feedback_id, rule_version_id)` e `(tenant_id, feedback_id, document_version_id)`; índice `(tenant_id, status)`;
   - sem `DELETE` para o `app_user`.
3. `scope_changes`: único parcial `(tenant_id, issue_id) WHERE status = 'pending'`; índice `(tenant_id, status)`; sem `DELETE`; a regra de P8.
4. `spec_versions.created_from_feedback_id`: FK composta `(tenant_id, created_from_feedback_id)` → `feedbacks`, criada `NOT VALID` (o banco local pode ter versões de teste com id inventado, como a FK de `rules.source_document_version_id` na 006); único parcial por feedback (um feedback gera no máximo uma versão).
5. Enums `feedback_source`, `feedback_outcome`, `override_status`, `scope_change_status`: criados na migração `0019`.
6. `domain_events.event_type`:
   - `feedback.submitted`: payload com `feedbackId`, `checkpoint`, `outcome`, `ruleVersionIds`, `documentVersionIds`, ACs afetados e `warningJustification` (a spec pede a justificativa na auditoria); nunca o texto do feedback;
   - `override.requested` e `override.decided`: regra e versão (ou documento e versão), justificativa, quem pediu, quem decidiu, decisão; a nota só como `hasNote`;
   - `scope_change.decided`: `status` (`approved`, `rejected` ou `resolved_in_tracker`, este com ator `system`), `feedbackId`, `hasNote`;
   - `spec.version_created` ganha `feedbackId` e `overriddenRuleVersionIds`;
   - `issue.transitioned` ganha os `trigger` `feedback`, `scope_change` e `scope_decision`; em `issue.comment_requested`, os `reason` `feedback`, `override` e `scope_change`.
7. Regras de integridade: P5, P6, P8 e P9; "tarefas `invalidated`…" sem mudança.

### `specs/glossario.md`

- `needs_info → ready`: a decisão no console só leva a `ready` com a DoR passando (P8).
- `impl_review → implementing`: "feedback aceito no CP2, ao salvar o delta".
- "Conhecimento": um trecho da base também pode barrar um feedback (P7).
- Ciclo do `Override`: um pedido por regra ou documento; negado fecha os demais.

### `specs/product.md`

- J4 e RF-019: o passo `--apply` depois da aprovação (P3). RF-018: o autor no corpo do comentário (P2).

### `specs/adr/0015-aplicacao-de-feedback.md` (novo)

Registra P3, P4 e P5: quem escreve a versão depois de um feedback liberado, por que a decisão no console não escreve spec, o `save_spec` como único ponto de gravação (inclusive no CP2) e o desconto das regras com override. Estende o ADR-0002 e o ADR-0003 sem revogá-los.

## Mudanças por camada

| Camada | O que muda | Arquivos/módulos |
|---|---|---|
| Contrato (Zod) | Schemas `feedbackInput`, `feedback`, `override`, `scopeChange`, as duas decisões, o pedido de override e `pendingFeedback`; `ruleConflict` no formato novo; `issueDetailSchema.feedback` deixa de ser `unknown[]`. Catálogo `FEEDBACK_MESSAGES` com os textos da tabela da spec e os de apoio. Funções de texto: linha do feedback no `get_issue`, avisos do status, corpo dos comentários do Jira (P2, override, escopo) | `packages/contracts/src/feedback.ts` (novo), `rules.ts`, `issues.ts`, `issue-context.ts`, `specs.ts`, `index.ts`; testes `feedback-parity.test.ts`, `feedback-spec-texts.test.ts` |
| Domínio | `feedback/decision.ts`, puro: `decideFeedbackOutcome(veredito, justificativa, checkpoint)` com a precedência; `decideOverride` (estado do pedido, quem pediu, checkpoint, irmãos); `decideScopeChange` (pendente, DoR, P8); `feedbackApplication` (o que o `save_spec` aceita: estado, feedback liberado, regras descontadas). `workflow/state-machine.ts`: ator novo `scope_approver` em `needs_info → ready`; `impl_review → implementing` entra em `DEDICATED_ROUTE_TRANSITIONS`. `specs/jobs.ts`: dados e resultado do job de conflito com documentos, ACs e mudança de escopo. `workflow/jobs.ts`: `feedbackId` opcional no job de comentário. Constantes: quantos trechos entram no julgamento (8) e o tamanho máximo de cada um | `packages/domain/src/feedback/*` (novo), `workflow/{state-machine,jobs}.ts`, `specs/jobs.ts`, `index.ts`; testes em `packages/domain/tests/` |
| Banco | Migração `0019_feedback` + `down/0019_feedback.sql` (detalhes em "Tabelas novas"). Repositórios novos `feedbacks.ts`, `overrides.ts` e `scope-changes.ts`. `specs.ts`: `insertSpecVersion` grava a ligação com o feedback. `issues.ts`: nada novo (a trava e `applyTransition` já existem) | `packages/db/src/schema/feedback.ts` (novo), `repositories/{feedbacks,overrides,scope-changes}.ts` (novos), `repositories/specs.ts`, `index.ts`, `migrations/` |
| Integrações | Nenhuma mudança de interface. O fake do Jira já guarda os comentários que os cenários conferem | — |
| IA | Juiz novo `FeedbackConflictJudge` (feedback × regras, trechos e ACs), sem fornecedor na interface. Prompt `feedback-conflict/prompt.v1.ts`: sistema fixo; feedback, regras, trechos e ACs entram como dado delimitado na mensagem do usuário, depois da varredura de segredos; saída estruturada com chaves curtas (`r1…`, `d1…`, `AC-n`). Adapter Anthropic com as mesmas opções de pedido do juiz da spec (60 s, sem nova tentativa do SDK) e `AiOutputError` com o consumo. Fake determinístico `FAKE_AI_FEEDBACK_CONFLICTS` (regra por começo do título e frase; documento por palavra do trecho e frase; escopo por frase e AC). O prompt da spec (`spec-conflict/prompt.v1.ts`) não muda | `packages/ai/src/feedback-conflict/*` (novo), `anthropic/feedback-conflict.ts`, `fake/feedback-judge.ts`, `factory.ts`, `index.ts` |
| Regras (motor) | `checkRuleConflict` com `subject: feedback`: carrega os ACs da versão atual da spec e pede os trechos por uma dependência injetada (`deps.searchKnowledge`), para `packages/rules` não importar `packages/knowledge`. Lotes de 50 regras; trechos e ACs vão só no primeiro lote. A chave do cache passa a incluir a versão da spec e os ids dos trechos. Consumo gravado como hoje (`rule_conflict_check`), mais o do embedding da consulta (`embedding`, com a tarefa). Com `subject: spec`, nada muda | `packages/rules/src/spec-conflict.ts` (ou `feedback-conflict.ts` ao lado), testes do pacote |
| Worker | O job `rule_conflict.check` passa o `searchKnowledge` de `@issue-pilot/knowledge` ao motor e confere os dados novos na borda. `workflow/issue-comment.ts`: com `feedbackId`, grava `feedbacks.external_comment_id` depois de publicar. `workflow/issue-intake.ts`: quando a entrada faz `needs_info → ready`, marca a mudança de escopo pendente como `resolved_in_tracker` e grava `scope_change.decided` na mesma transação | `apps/worker/src/specs/rule-conflict.ts`, `workflow/{issue-comment,issue-intake,tracker}.ts` |
| API | Módulo novo `feedback`: `FeedbackController` (`GET`/`POST /issues/{key}/feedback`, `POST /feedback/{id}/overrides`), `OverridesController` (`GET /overrides`, `POST /overrides/{id}/decision`), `ScopeChangesController` (`GET /scope-changes`, `POST /scope-changes/{id}/decision`), com `FeedbackService`, `OverridesService` e `ScopeChangesService`. Módulo `specs`: `SpecsService.save` com as regras do feedback; `SpecContextService` com `pendingFeedback`. Módulo `workflow`: `IssueQueryService` preenche `IssueDetail.feedback` e os avisos; `WorkflowService.transition` recusa as transições com rota própria. Detalhes abaixo da tabela | `apps/api/src/modules/feedback/*` (novo), `modules/specs/{specs.service,spec-context.service,mappers}.ts`, `modules/workflow/{issue-query.service,workflow.service,issue-access}.ts`, `app.module.ts` |
| MCP server | Ferramentas novas de pipeline em `tools/feedback.ts`: `submit_feedback` e `request_override`. `save_spec` aceita `feedbackId` e escolhe o texto de sucesso ("Feedback aceito…" ou "Override aprovado…"). `get_issue_context` mostra `pendingFeedback` em bloco de dado. `get_issue` mostra o histórico de feedback. `messages.ts` com os códigos novos, se houver. Versão 0.6.0 | `apps/mcp-server/src/tools/{feedback,specs,issues}.ts`, `messages.ts`, `version.ts` |
| Plugin | Comando novo `commands/feedback.md` (as três formas: texto com `--justify` opcional, `--request-override`, `--apply`). `agents/spec-writer.md`: aplicar feedback como delta (só o que o feedback pede; `invalidate`/`add`; `feedbackId` no `save_spec`). `agents/rule-guardian.md`: conferir uma reformulação antes de enviar. `commands/spec.md`: aplicar `pendingFeedback` quando houver. `plugin.json` 0.6.0; `README.md` | `plugin/` |
| Web | Mockup primeiro (P1). Rota `/aprovacoes-pendentes`: `page.tsx` (servidor), `approvals-screen.tsx` (cliente), `actions.ts`, `approval-options.ts` (sem `"use client"`). Abas pela query (`?aba=escopo`), cada uma só para quem tem a permissão. Diálogo de decisão com nota; o aviso de sucesso e o erro (409) aparecem dentro do diálogo. Menu "Aprovações pendentes" para quem tem `overrides.approve` ou `scope_changes.approve` em algum escopo, com o selo de contagem (a soma das duas listas pendentes, lida no layout) | `design/telas/aprovacoes-pendentes.html`, `design/README.md`, `apps/web/app/(console)/aprovacoes-pendentes/*`, `apps/web/lib/menu.ts`, `components/app-shell/*`, `apps/web/tests/menu.test.ts` |
| Infra / configuração | Nenhuma variável nova. O worker já tem `VOYAGE_API_KEY` e a fila `conflicts`; o e2e já sobe com IA, embeddings e Jira fake | — |

**`POST /issues/{key}/feedback` na API.** Em ordem:
1. `pipeline.execute` no projeto da tarefa; repositório no projeto (409); texto não vazio (400).
2. Estado `spec_review` ou `impl_review` (409 com o texto da spec); a tarefa tem spec.
3. Limite por usuário (o mesmo contador da validação de conflito) e veredito (`runRuleConflictCheck`; 503).
4. `decideFeedbackOutcome`.
5. Se o resultado pede comentário (`accepted` ou `scope_change`), o job `issue.comment` entra na fila primeiro, com a espera de 5 s da 009; se a fila recusar, 503 e nada é gravado (a repetição reaproveita o veredito do cache).
6. Transação com a tarefa travada: confere o estado de novo, grava o feedback, `feedback.submitted`, `issue.comment_requested` e, conforme o caso, o `ScopeChange` e a transição (`spec_review → spec_generating` do dev; `→ needs_info` do sistema). Se a transação falhar, o job do comentário é retirado (`cancelComment`).
7. Depois do commit: `enqueueSync` quando houve transição.

**Pedido de override.** Só o autor do feedback, com a tarefa ainda no checkpoint. Um pedido por conflito bloqueante (regra blocker ou documento), um comentário no Jira e um `override.requested` por pedido.

**Decisão de override.** `overrides.approve` no projeto da tarefa (403), pedido ainda `requested` (409), decisor diferente de quem pediu (409). Negar: grava a nota, fecha os irmãos pendentes (P6) e comenta no Jira. Aprovar: exige a tarefa no checkpoint (P9). Com o último irmão aprovado, o feedback vira `overridden` e fica com aplicação pendente; se o veredito guardado tinha mudança de escopo (`scope_verdict`), o `ScopeChange` é criado nesse momento e a tarefa vai a `needs_info`, como num feedback de escopo (o override libera a regra, não a decisão do PO).

**Decisão de mudança de escopo.** `scope_changes.approve` no projeto (as permissões efetivas já consideram `scopeChangeApprover`, então o Tech Lead recebe 403 no padrão `po_only` sem código novo). Grava a decisão e `scope_change.decided`; com a tarefa em `needs_info` e a DoR passando, faz `needs_info → ready` com o ator `scope_approver` (P8). Aprovada, o feedback fica com aplicação pendente.

**`save_spec` com `feedbackId`.** Depois das recusas baratas da 011: o feedback é da tarefa, está liberado (`accepted`, `overridden` com tudo aprovado, ou `scope_change` aprovada) e sem versão. Estado aceito: `spec_generating`, ou `impl_review` quando o feedback é do CP2 e não passou por mudança de escopo. No veredito, saem os conflitos das versões de regra com override aprovado para esse feedback. Na transação: a versão, `resulting_spec_version`, `spec.version_created` e a transição (`→ spec_review` com o `spec-writer`, ou `impl_review → implementing` em nome do dev).

**Quando um feedback deixa de estar pendente de aplicação.** `pendingFeedback` só lista o que ainda pode virar versão: feedback do CP1 com a tarefa em `spec_review` ou `spec_generating`; do CP2 com a tarefa em `impl_review`; mudança de escopo aprovada com a tarefa em `ready` ou `spec_generating`. Se a tarefa seguiu adiante sem aplicar (o dev aprovou o plano, por exemplo), o feedback some da lista e fica só no histórico.

**Avisos no `/issue-pilot:status`.** Vêm do feedback mais recente da tarefa: override aguardando, aprovado (com o comando para aplicar) ou negado (com a nota); mudança de escopo aguardando o PO, aprovada (com o comando) ou recusada (com a nota).

## Tabelas novas

`feedbacks`, `overrides` e `scope_changes`, todas com `tenant_id NOT NULL`, RLS habilitado e forçado com a policy `tenant_isolation` no padrão `nullif(current_setting('app.tenant_id', true), '')::uuid`, e FKs compostas com o tenant (`issues`, `users`, `rule_versions`, `knowledge_document_versions`, `feedbacks`). A parte manual (RLS, policies, grants sem `DELETE`, índices parciais, o check de `overrides` e a FK `NOT VALID` de `spec_versions`) vai no fim do SQL gerado, depois de `--> statement-breakpoint`. A migração tem `down` (`packages/db/migrations/down/0019_feedback.sql`), que remove a FK, as três tabelas e os quatro enums.

Teste de isolamento: as três entram em `BUSINESS_TABLES` e em `NO_DELETE_TABLES` de `packages/db/tests/isolation.test.ts`. Testes dos repositórios (`feedbacks-repo.test.ts`, `overrides-repo.test.ts`, `scope-changes-repo.test.ts`) cobrem os únicos parciais, o check de regra ou documento, as atualizações condicionais (decidir só o que está pendente) e a FK nova.

Nenhuma função `SECURITY DEFINER` nova: não há leitura sem tenant.

## Pendências herdadas

| De | Pendência | Como é atendida |
|---|---|---|
| 005 | `listEffectiveRules`, juiz com saída estruturada, `redactSecrets`, `aiUsageRepo` | Reaproveitados pelo motor; juiz novo ao lado do da spec |
| 006 | `searchKnowledge` para o cenário do trecho; `Rule.sourceDocument` | O worker injeta `searchKnowledge` no motor; a citação sai em `RuleConflict.document` |
| 007 | Nota antiga: `check_rule_conflict` "entra aqui" | Superada pela 011; a nota da spec 012 é corrigida no fechamento |
| 007 | Erros da API chegam pelo texto da própria API | Os 409 e o 400 do feedback chegam assim; sem código novo em `messages.ts` além do que a Fase A mostrar necessário |
| 009 | "Autor = eu": o comentário sai com a conta da integração | P2: nome do dev no corpo |
| 009 | Sem tabela de comentários; nova tentativa pode duplicar | Continua assim (limite conhecido da 009); `feedbacks.external_comment_id` guarda o id quando o worker publica |
| 009 | `needs_info → ready` só tem o ator `system` | Ator novo `scope_approver`; o service confere `scope_changes.approve` |
| 009 | `spec_review → needs_info` e `impl_review → needs_info` são do sistema | Feitas pelo `FeedbackService` (e pelo `OverridesService`, no caso do `scope_verdict`) |
| 010 | `IssueDetail.feedback` sempre `[]`; linha "Feedback: nenhum." | Preenchidos; a linha do `get_issue` ganha os textos de apoio abaixo |
| 010 | Mudança de escopo × DoR: marcar `resolved_in_tracker` na entrada | `issue-intake.ts`, na transação da transição |
| 010 | Nota da decisão recusada em `IssueStatus.notices`; próximo passo de `needs_info` sem campos | Avisos novos; o próximo passo existente não muda |
| 011 | Trechos da base, ACs e mudança de escopo no julgamento; citação de documento | Motor e juiz do feedback; `RuleConflict.source`/`document` |
| 011 | `created_from_feedback_id` sem FK | FK `NOT VALID` na `0019` |
| 011 | Texto do 422 de feedback | Não há 422: o feedback recusado é um 201 com `outcome: rejected_conflict`, e o texto é montado pelo CLI a partir de `FEEDBACK_MESSAGES` |
| 011 | `rule-guardian` só confere e explica | Usado pelo comando para conferir uma reformulação sem registrá-la |
| 011 | P11 (edição no Jira durante a geração) | Continua aberta na spec 011; não é tocada aqui |
| 013 | Cenário "Feedback aceito no CP2 gera delta" | A parte do servidor fica pronta e testada na API; nota "Deixado pronto pela 012" na spec 013 (o `dev` lê `pendingDelta`; `impl_review → implementing` é do `save_spec`) |

## Estratégia de testes

**Aceite** (playwright-bdd; `RF-018-feedback.feature`, `RF-019-override.feature`, `RF-020-mudanca-de-escopo.feature`; `steps/feedback.steps.ts` e `steps/feedback.shared.ts`). O CLI é o MCP server real por stdio, o Jira é o fake com a pasta compartilhada e a IA é o fake do worker do e2e. Como na 011, o passo `rodo "/issue-pilot:feedback …"` simula o comando com as ferramentas reais: `submit_feedback` e, se aceito, o `spec-writer` simulado salva um delta de fixture (`T-3` invalidada, `T-4` nova) com o `feedbackId`.

| Cenário da spec | Como |
|---|---|
| Feedback aceito no CP1 | Comentário no fake do Jira com o nome do dev no corpo; `GET /spec` com a v2 (`T-3` invalidada, `T-4` nova); eventos de ida e volta; texto exato |
| Conflito com regra blocker | Frase do fake; texto com regra e versão; nenhuma versão; evento `feedback.submitted` com `rejected_conflict` e a regra |
| Conflito com trecho da base | Documento enviado em duas versões e indexado (`waitForIngestion`); recusa citando "politica-lgpd.pdf · versão 2" |
| Regra warning sem e com justificativa | Texto exato; depois, aceito com a justificativa no comentário e no evento |
| Pedir override | Texto exato; comentário no Jira; o pedido aparece na tela para Tech Lead e para Admin |
| Override aprovado | Tech Lead aprova na tela; `overridden`; evento com regra, versão, justificativa, quem pediu e quem aprovou; comentário; `--apply` gera a versão e mostra o texto |
| Override negado | Nota no `/issue-pilot:status` |
| Quem pediu não aprova | Tech Lead que pediu tenta aprovar: 409 e o texto na tela |
| Developer não aprova | 403 `FORBIDDEN` pela API |
| Mudança de escopo | `needs_info`; comentário ao PO com o AC-2; aparece na tela; texto exato |
| PO aprova | Tela; `ready`; `/issue-pilot:spec` gera a v3 com o `feedbackId` |
| PO recusa | `spec_review` (ou `impl_review`, no CP2; revisto em 2026-12-17); nota no status; nenhuma aplicação pendente |
| PO resolve no Jira | Edição no fake + webhook; `resolved_in_tracker`; `ready` |
| Tech Lead quando permitido / sem permissão | Configuração do tenant; decisão aceita; 403 no padrão |
| Fora de checkpoint; vazio | Textos exatos |

Os steps de tela supõem rótulos que o mockup confirma. A acessibilidade da tela nova entra na checagem do axe que as outras telas já têm.

**API** (`apps/api/tests/feedback.test.ts`, `overrides.test.ts`, `scope-changes.test.ts`, casos novos em `specs.test.ts`; fila simulada com vereditos programados):
- feedback: cada resultado nos dois checkpoints; precedência; warning com e sem justificativa; 400, 401, 403, 404, 409 de estado, de repositório e sem spec, 429, 503; fila do comentário fora (503, nada gravado); corrida entre dois envios; comentário retirado se a transação falha;
- override: pedido por regra e por documento, vários conflitos (P6), só o autor, fora do checkpoint; decisão com cada 409, irmãos fechados, `scope_verdict` virando mudança de escopo, permissão por projeto;
- mudança de escopo: aprovar e recusar, P8 com a DoR falhando, já decidida, `po_only` × `po_or_tech_lead`, listas limitadas aos projetos do usuário;
- `save_spec` com feedback: CP1, CP2 (`impl_review → implementing`, `approved_version` intacta, `gate_iteration` zerado), feedback de outra tarefa, não liberado, já aplicado, regra com override descontada, regra com versão nova barrando de novo;
- contexto com `pendingFeedback` (segredos redigidos; some quando a tarefa segue);
- leitura: `IssueDetail.feedback`, `GET /feedback`, avisos do status;
- transições fechadas na rota genérica; paridade do contrato e textos da spec.

**Worker:**
- conflito de feedback: regras + trechos + ACs chegam ao juiz já redigidos; sem regra e sem trecho, ainda julga o escopo; cache por versão da spec e trechos; consumo gravado, inclusive com `AiOutputError`; `subject: spec` sem mudança;
- entrada: `resolved_in_tracker` na transição, e nada quando não há mudança pendente;
- comentário: `external_comment_id` gravado.

**Unidade:**
- domínio: as quatro funções de decisão; a máquina de estados com o ator novo e as transições fechadas (válidas e inválidas);
- ai: o prompt só põe dado na mensagem do usuário, delimitado; parse da saída; recusa e corte; o fake;
- rules: o motor com a busca injetada;
- db: isolamento e os três repositórios;
- contracts: paridade, textos contra a tabela da spec;
- MCP server: as duas ferramentas novas, `save_spec` com feedback, o contexto e o `get_issue`;
- web: menu com o item novo e a contagem;
- `plugin.test.ts`: o comando novo, os agentes alterados e a versão.

## Dependências novas

Nenhuma. `packages/rules` não passa a depender de `packages/knowledge` (a busca é injetada pelo worker).

## Riscos e decisões

- **ADR-0015 (escrito na Fase A).** Aplicação do feedback sempre pelo Claude Code do dev, via `save_spec` (P3 a P5). Consequência: um override aprovado ou uma mudança de escopo aprovada não mudam a spec até o dev rodar o comando; o aviso no status é o que cobre esse intervalo.
- **Custo de IA.** Uma chamada ao juiz por feedback enviado (texto de até 10 mil caracteres, regras efetivas, 8 trechos, ACs), mais um embedding da consulta. O limite por usuário da 011 vale também aqui. A versão gerada pelo feedback paga o veredito do `save_spec` como qualquer versão. Nenhum job novo é agendado, então a armadilha "Testes × worker do compose" não ganha caso.
- **Feedback liberado × veredito do `save_spec`.** O desconto de P5 vale só para regras com override. Um feedback com conflito de documento e override não esbarra no `save_spec`, que não julga documentos. Um feedback aceito pode, ainda assim, gerar uma spec que o `save_spec` recusa por outra regra: o `spec-writer` corrige, como na 011.
- **Falso positivo do juiz.** Mudança de escopo detectada por engano manda a tarefa ao PO. O prompt pede "na dúvida, não aponte"; o PO resolve em um clique ("Manter escopo"). Medir no roteiro manual.
- **Prazo.** O julgamento do feedback faz um embedding e uma chamada ao modelo dentro dos 29 s da espera. Se estourar, 503 e o dev repete (o cache atende).
- **Decisões de margem que tomei no plano** (valem com a aprovação dele):
  - feedback com conflito e mudança de escopo ao mesmo tempo é recusado pelo conflito; o escopo fica guardado e vira `ScopeChange` se o override for aprovado;
  - só o autor do feedback pede o override dele;
  - um feedback gera no máximo uma versão, e cada versão aplica um feedback; com mais de um pendente, o comando aplica do mais antigo para o mais novo;
  - feedback recusado só por regra warning não aceita override (o caminho é `--justify`);
  - a decisão da mudança de escopo não gera comentário no Jira (a spec só pede o registro); a do override gera, aprovada ou negada;
  - recusada a mudança de escopo, a tarefa volta a `ready` mesmo vinda do CP2, como a spec diz: o dev roda `/issue-pilot:spec` e segue o caminho até o checkpoint de novo (**revisto em 2026-12-17:** a recusa devolve a tarefa ao checkpoint de onde veio o feedback; ver a spec);
  - as listas do console não têm paginação (no máximo 200, as mais antigas primeiro);
  - a nota é opcional nas duas decisões; sem nota, o texto termina no nome;
  - o `rule-guardian` não entra no caminho do envio: o veredito que vale é o do `POST /feedback`.
- **Textos novos, para aprovar com o plano** (não estão na tabela da spec; entram nela antes do código):
  - sem feedback a aplicar (`--apply`): `Não há feedback a aplicar em {key}.`
  - override já pedido (409): `Este feedback já tem um pedido de override.`
  - sem feedback recusado (`--request-override`): `Não há feedback recusado por conflito em {key} para pedir override.`
  - tarefa sem spec (409): `A tarefa {key} ainda não tem spec. Rode /issue-pilot:spec --id {key}.`
  - pedido ou mudança já decididos (409): `Este pedido já foi decidido.` e `Esta mudança de escopo já foi decidida.`
  - avisos do status:
    - `Pedido de override aguardando aprovação de um Tech Lead ou Admin.`
    - `Override aprovado por {nome}. Rode /issue-pilot:feedback --id {key} --apply para aplicar o feedback.`
    - `Mudança de escopo aguardando a validação do PO.`
    - `Mudança de escopo aprovada por {nome}. Rode /issue-pilot:spec --id {key} para aplicar o feedback.`
    - `Mudança de escopo recusada por {nome}: {nota}`
  - comentários no Jira:
    - feedback: `Feedback de {nome} (checkpoint {n}): {texto}`, com a linha `Justificativa: {motivo}` quando houver;
    - override por documento: `Override pedido por {nome} para o documento "{título} · versão {n}". Aguardando aprovação de um Tech Lead ou Admin.`
    - decisão: `Override aprovado por {nome} para a regra "{regra}" (v{n}). Justificativa: {justificativa}` e `Override negado por {nome} para a regra "{regra}" (v{n}).`
  - `get_issue`: `Feedback: {n} no histórico.` seguido de uma linha por feedback: `{data} [{resultado}] {texto}`.
  - os textos da tela (estados vazios, rótulos do diálogo, avisos de sucesso) chegam com o mockup, com selo "proposto".
- **Roteiro manual (usuário).** No fechamento entra o passo a passo com o Claude Code real, a Claude API real e o Jira gratuito: feedback aceito; regra blocker provocada; override pedido e aprovado no console por outro usuário, com `--apply`; mudança de escopo aprovada no console e outra resolvida editando a tarefa; o tempo do veredito medido. Antes de religar o worker do compose, conferir as filas, como o `AGENTS.md` manda.

## Conferência com a constituição

- [x] Respeita a stack e a arquitetura definidas (spec escrita no Claude Code do dev; veredito só do servidor, no worker; API sem importar `packages/ai` nem ler o Jira; domínio sem fornecedor; ORM só em `packages/db`)
- [x] Contrato atualizado antes do código (lista acima, na Fase A, com o ADR-0015, o glossário e o PRD)
- [x] Testes de aceite antes da implementação (RF-018, RF-019 e RF-020 falhando na Fase A)
- [x] Sem segredos no código; nenhuma variável nova
