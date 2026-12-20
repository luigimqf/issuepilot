import type { BackoffStrategy, Job, Processor } from "bullmq";
import type {
  ClaudeMdRuleJudge,
  RuleConsistencyJudge,
  RuleSuggester,
  FeedbackConflictJudge,
  SpecConflictJudge,
} from "@issue-pilot/ai";
import type { DbClient } from "@issue-pilot/db";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  ASSIGNED_INTAKE_JOB,
  CONFLICTS_QUEUE,
  ISSUE_COMMENT_JOB,
  ISSUE_CONTEXT_JOB,
  ISSUE_INTAKE_JOB,
  ISSUE_SYNC_JOB,
  ISSUE_SYNC_SWEEP_JOB,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGESTION_SWEEP_JOB,
  KNOWLEDGE_QUEUE,
  KNOWLEDGE_RULES_SUGGEST_JOB,
  RULE_CONFLICT_JOB,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_SWEEP_JOB,
  RULES_QUEUE,
  SPEC_GENERATING_TIMEOUT_JOB,
  syncBackoffMs,
  WEBHOOK_DELIVERIES_PURGE_JOB,
  WEBHOOK_EVENTS_JOB,
  WORKFLOW_QUEUE,
  type ClaudeMdRuleJobData,
  type IssueCommentJobData,
  type IssueSyncJobData,
  type KnowledgeIngestJobData,
  type KnowledgeRulesSuggestJobData,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import type {
  CredentialVault,
  IntegrationProviders,
  RedisLockClient,
} from "@issue-pilot/integrations";
import { searchKnowledge, type DocumentStorage, type Embedder } from "@issue-pilot/knowledge";
import { checkFeedbackConflict, type RuleConflictCache } from "@issue-pilot/rules";
import { reconcileJiraWebhooks } from "./integrations/jira-webhooks-reconcile.js";
import { refreshDueJiraWebhooks } from "./integrations/jira-webhooks-refresh.js";
import {
  processKnowledgeIngest,
  processKnowledgeRulesSuggest,
  sweepKnowledgeIngestion,
} from "./knowledge/ingestion.js";
import { log } from "./logger.js";
import { processClaudeMdConsistencyCheck } from "./rules/claude-md-consistency.js";
import { processRuleConsistencyCheck, sweepPendingRuleConsistency } from "./rules/consistency.js";
import { processIssueContext } from "./specs/issue-context.js";
import { processRuleConflict } from "./specs/rule-conflict.js";
import { purgeWebhookDeliveries } from "./workflow/deliveries-purge.js";
import { processIssueComment } from "./workflow/issue-comment.js";
import {
  intakeIssueByKey,
  processAssignedIntake,
  processIssueIntake,
  type IssueIntakeDeps,
} from "./workflow/issue-intake.js";
import { processIssueSync, requeueIfPendingAfterSync } from "./workflow/issue-sync.js";
import { timeOutSpecGenerating } from "./workflow/spec-timeout.js";
import { sweepPendingIssueSync } from "./workflow/sync-sweep.js";
import { processPullRequestEvents } from "./workflow/pull-request-events.js";
import { processWebhookEvents } from "./workflow/webhook-events.js";
import type { IssueSyncEnqueueOptions } from "./workflow/enqueue.js";

export interface QueueDefinition {
  name: string;
  processor: Processor;
  concurrency?: number;
  /** Jobs repetíveis da fila (`upsertJobScheduler`: idempotente a cada subida do worker). */
  schedulers?: Array<{ id: string; pattern: string; jobName: string }>;
  /** Espera entre tentativas dos jobs com `backoff: { type: "custom" }` (o exponencial do BullMQ não tem teto). */
  backoffStrategy?: BackoffStrategy;
  /**
   * Chamado no evento `completed` do `Worker`, quando o job já saiu do Redis. Uma falha aqui só é logada por
   * quem liga o evento (`main.ts`).
   */
  onCompleted?: (job: Job) => Promise<void>;
}

export interface WorkerDeps {
  db: DbClient;
  providers: IntegrationProviders;
  vault: CredentialVault;
  /** Trava do webhook do Jira, compartilhada com a API. */
  redis: RedisLockClient;
  /** Base pública dos webhooks (`WEBHOOK_BASE_URL` ou `API_URL`), a mesma da API. */
  webhookBaseUrl: string;
  /** Juiz de consistência regra × regra (`@issue-pilot/ai`: Claude API ou fake). */
  ruleConsistency: RuleConsistencyJudge;
  /** Enfileira `rules.consistency.check` na fila `rules` (usado pela varredura diária). */
  enqueueRuleConsistency: (job: RuleConsistencyJobData) => Promise<void>;
  /** Juiz de consistência `CLAUDE.md` × regra (`@issue-pilot/ai`: Claude API ou fake; feature 008). */
  claudeMdConsistency: ClaudeMdRuleJudge;
  /** Enfileira `claude_md.consistency.check` para uma regra, depois da checagem regra × regra. */
  enqueueClaudeMdConsistency: (job: ClaudeMdRuleJobData) => Promise<void>;
  /** Storage dos documentos da base de conhecimento (S3; arquivo nos testes). */
  storage: DocumentStorage;
  /** Embeddings dos trechos (`@issue-pilot/knowledge`: Voyage ou fake). */
  embedder: Embedder;
  /** Sugestão de regras a partir de documento indexado (`@issue-pilot/ai`: Claude API ou fake). */
  ruleSuggester: RuleSuggester;
  /** Enfileira `knowledge.ingest` na fila `knowledge` (usado pela varredura). */
  enqueueKnowledgeIngest: (job: KnowledgeIngestJobData) => Promise<void>;
  /** Enfileira `knowledge.rules.suggest` na fila `knowledge`. */
  enqueueKnowledgeRulesSuggest: (job: KnowledgeRulesSuggestJobData) => Promise<void>;
  /**
   * Enfileira `issue.sync` na fila `workflow` (webhook com divergência, timeout e varredura; feature 009).
   * `restart` (transição): recomeça o job que espera nova tentativa.
   */
  enqueueIssueSync: (job: IssueSyncJobData, options?: IssueSyncEnqueueOptions) => Promise<void>;
  /** Enfileira `issue.comment` na fila `workflow` (comentário da DoR ao PO; feature 010). */
  enqueueIssueComment: (job: IssueCommentJobData) => Promise<void>;
  /** Retira um `issue.comment` enfileirado cujo pedido não foi registrado. */
  cancelIssueComment: (job: IssueCommentJobData) => Promise<void>;
  /** Juiz de conflito da spec e do feedback com as regras (`@issue-pilot/ai`; feature 011). */
  specConflict: SpecConflictJudge;
  /** Juiz do feedback: regras, trechos da base e critérios de aceite (`@issue-pilot/ai`; feature 012). */
  feedbackConflict: FeedbackConflictJudge;
  /** Onde o veredito do conflito fica guardado (o Redis do worker; ADR-0014). */
  ruleConflictCache?: RuleConflictCache;
  /** `RULE_CONFLICT_CACHE_TTL_SECONDS` (padrão: 30 minutos). */
  ruleConflictCacheTtlSeconds?: number;
  /** Base da espera entre tentativas da sincronização (`ISSUE_SYNC_BACKOFF_BASE_MS`; padrão 1 min). */
  issueSyncBackoffBaseMs?: number;
  /** Tempo em `spec_generating` até o timeout (`SPEC_GENERATING_TIMEOUT_MINUTES`; padrão 2 h). */
  specGeneratingTimeoutMs?: number;
}

export const INTEGRATIONS_QUEUE = "integrations";
export const JIRA_WEBHOOKS_REFRESH_JOB = "jira.webhooks.refresh";
export const JIRA_WEBHOOKS_RECONCILE_JOB = "jira.webhooks.reconcile";

/** Nunca a mensagem: erros do banco trazem parâmetros da consulta. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : "erro");

/** A entrega do webhook veio do GitHub (os dados do job vêm do Redis). */
const isGithubDelivery = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  (data as { provider?: unknown }).provider === "github";

/**
 * Filas atendidas por este worker. A fila `workflow` (feature 009) sincroniza as tarefas com o issue tracker,
 * publica comentários, processa os eventos de webhook e roda o timeout de `spec_generating`, a varredura das
 * sincronizações pendentes e a retenção das entregas. A fila `rules` confere a consistência regra × regra (feature 005) e `CLAUDE.md` × regra (feature
 * 008); a fila `knowledge` (feature 006)
 * indexa os documentos da base de conhecimento e pede as regras sugeridas.
 */
export function createQueues(deps: WorkerDeps): QueueDefinition[] {
  return [
    {
      name: INTEGRATIONS_QUEUE,
      schedulers: [
        // Diário, às 05:30 UTC (02:30 em São Paulo): reconcilia o filtro antes da renovação.
        {
          id: JIRA_WEBHOOKS_RECONCILE_JOB,
          pattern: "30 5 * * *",
          jobName: JIRA_WEBHOOKS_RECONCILE_JOB,
        },
        // Diário, às 06:00 UTC (03:00 em São Paulo).
        { id: JIRA_WEBHOOKS_REFRESH_JOB, pattern: "0 6 * * *", jobName: JIRA_WEBHOOKS_REFRESH_JOB },
      ],
      processor: async (job) => {
        if (job.name === JIRA_WEBHOOKS_RECONCILE_JOB) {
          const outcomes = await reconcileJiraWebhooks(deps, (integrationId, error) =>
            log("error", "falha inesperada ao reconciliar webhook do Jira", {
              integrationId,
              error: errorName(error),
            }),
          );
          const count = (result: string) => outcomes.filter((o) => o.result === result).length;
          const summary = {
            registered: count("registered"),
            removed: count("removed"),
            unchanged: count("none"),
            errors: count("error"),
          };
          log("info", "webhooks do Jira reconciliados", summary);
          return summary;
        }
        if (job.name !== JIRA_WEBHOOKS_REFRESH_JOB) {
          log("warn", "job desconhecido na fila", { queue: INTEGRATIONS_QUEUE, job: job.name });
          return;
        }
        const outcomes = await refreshDueJiraWebhooks(deps, (integrationId, error) =>
          log("error", "falha inesperada ao renovar webhook do Jira", {
            integrationId,
            error: errorName(error),
          }),
        );
        const count = (result: string) => outcomes.filter((o) => o.result === result).length;
        log("info", "webhooks do Jira renovados", {
          refreshed: count("refreshed"),
          errors: count("error"),
          skipped: count("skipped"),
        });
        return { refreshed: count("refreshed"), errors: count("error") };
      },
    },
    {
      name: RULES_QUEUE,
      schedulers: [
        // Diário, às 04:30 UTC (01:30 em São Paulo): versões de regra que ficaram sem checagem.
        {
          id: RULE_CONSISTENCY_SWEEP_JOB,
          pattern: "30 4 * * *",
          jobName: RULE_CONSISTENCY_SWEEP_JOB,
        },
      ],
      processor: async (job) => {
        if (job.name === RULE_CONSISTENCY_CHECK_JOB) {
          return processRuleConsistencyCheck(deps, job.data);
        }
        // CLAUDE.md × regra (feature 008): por evento, sem varredura agendada.
        if (job.name === CLAUDE_MD_CONSISTENCY_CHECK_JOB) {
          return processClaudeMdConsistencyCheck(deps, job.data);
        }
        if (job.name === RULE_CONSISTENCY_SWEEP_JOB) {
          const summary = await sweepPendingRuleConsistency(deps, (tenantId, error) =>
            log("error", "falha ao reenfileirar a consistência das regras", {
              tenantId,
              error: errorName(error),
            }),
          );
          log("info", "varredura de consistência das regras", { ...summary });
          return summary;
        }
        log("warn", "job desconhecido na fila", { queue: RULES_QUEUE, job: job.name });
      },
    },
    {
      name: KNOWLEDGE_QUEUE,
      // Duas ingestões por vez: cada uma segura o arquivo (até 20 MB) e os vetores em memória.
      concurrency: 2,
      schedulers: [
        // A cada 10 minutos: ingestões paradas e sugestões de regras que ficaram sem rodar.
        {
          id: KNOWLEDGE_INGESTION_SWEEP_JOB,
          pattern: "*/10 * * * *",
          jobName: KNOWLEDGE_INGESTION_SWEEP_JOB,
        },
      ],
      processor: async (job) => {
        if (job.name === KNOWLEDGE_INGEST_JOB) {
          // `attemptsMade` conta as tentativas anteriores: na última, a falha passageira vira "Falhou".
          const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
          return processKnowledgeIngest(deps, job.data, { lastAttempt });
        }
        if (job.name === KNOWLEDGE_RULES_SUGGEST_JOB) {
          return processKnowledgeRulesSuggest(deps, job.data);
        }
        if (job.name === KNOWLEDGE_INGESTION_SWEEP_JOB) {
          const summary = await sweepKnowledgeIngestion(deps);
          log("info", "varredura da base de conhecimento", { ...summary });
          return summary;
        }
        log("warn", "job desconhecido na fila", { queue: KNOWLEDGE_QUEUE, job: job.name });
      },
    },
    {
      name: WORKFLOW_QUEUE,
      // Cada job fala com o Jira de uma tarefa; algumas em paralelo não disputam a mesma linha.
      concurrency: 4,
      // 8 tentativas: 1, 2, 4, 8, 16, 32 e 60 min de espera (RF-014: exponencial até 1 h).
      backoffStrategy: (attemptsMade) => syncBackoffMs(attemptsMade, deps.issueSyncBackoffBaseMs),
      schedulers: [
        // A cada 10 minutos: `spec_generating` há mais de 2 h volta ao estado anterior.
        {
          id: SPEC_GENERATING_TIMEOUT_JOB,
          pattern: "*/10 * * * *",
          jobName: SPEC_GENERATING_TIMEOUT_JOB,
        },
        // A cada 10 minutos: sincronizações `pending` cujo job não entrou na fila.
        { id: ISSUE_SYNC_SWEEP_JOB, pattern: "5-59/10 * * * *", jobName: ISSUE_SYNC_SWEEP_JOB },
        // Diário, às 05:00 UTC (02:00 em São Paulo): retenção de 30 dias das entregas de webhook.
        {
          id: WEBHOOK_DELIVERIES_PURGE_JOB,
          pattern: "0 5 * * *",
          jobName: WEBHOOK_DELIVERIES_PURGE_JOB,
        },
      ],
      // A transição gravada depois de o job marcar `synced` não conseguiu enfileirar (o job ainda estava
      // ativo, com o mesmo id): ao terminar, a tarefa que voltou a `pending` ganha outro job.
      onCompleted: async (job) => {
        if (job.name !== ISSUE_SYNC_JOB) return;
        await requeueIfPendingAfterSync(
          { db: deps.db, enqueueIssueSync: (data) => deps.enqueueIssueSync(data) },
          job.data,
        );
      },
      processor: async (job) => {
        // `attemptsMade` conta as tentativas anteriores: na última, a falha passageira vira `failed`.
        const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
        // Entrada na pipeline (feature 010): o mesmo caminho para o webhook, o `list` e a revalidação.
        const intakeDeps: IssueIntakeDeps = {
          ...deps,
          onError: (what, error) =>
            log("error", "falha na entrada na pipeline", { what, error: errorName(error) }),
        };
        if (job.name === ISSUE_INTAKE_JOB) {
          return processIssueIntake(intakeDeps, job.data);
        }
        // Contexto da spec (feature 011): só lê a tarefa no tracker; o conteúdo nunca é logado.
        if (job.name === ISSUE_CONTEXT_JOB) {
          const result = await processIssueContext(deps, job.data);
          log("info", "contexto da tarefa lido no tracker", { status: result.status });
          return result;
        }
        if (job.name === ASSIGNED_INTAKE_JOB) {
          return processAssignedIntake(intakeDeps, job.data);
        }
        if (job.name === ISSUE_SYNC_JOB) {
          return processIssueSync(deps, job.data, { lastAttempt });
        }
        if (job.name === ISSUE_COMMENT_JOB) {
          return processIssueComment(deps, job.data, { lastAttempt });
        }
        // Entrega do GitHub sobre o PR de uma tarefa (feature 014): merge, fechamento e revisão.
        if (job.name === WEBHOOK_EVENTS_JOB && isGithubDelivery(job.data)) {
          return processPullRequestEvents(
            {
              db: deps.db,
              providers: deps.providers,
              enqueueIssueSync: deps.enqueueIssueSync,
              // O mesmo motor do `rule_conflict.check` com `subject: feedback` (regras, base e critérios).
              judgeFeedback: (data) =>
                checkFeedbackConflict(
                  {
                    db: deps.db,
                    feedbackJudge: deps.feedbackConflict,
                    cache: deps.ruleConflictCache,
                    cacheTtlSeconds: deps.ruleConflictCacheTtlSeconds,
                    onCacheError: (error) =>
                      log("warn", "cache do veredito indisponível", { error: errorName(error) }),
                    searchChunks: ({ tenantId, query, scopes, limit }) =>
                      searchKnowledge(
                        { db: deps.db, embedder: deps.embedder },
                        { tenantId, query, scopes, limit },
                      ),
                  },
                  data,
                ),
              onEnqueueError: (issueId, error) =>
                log("error", "falha ao enfileirar a sincronização da tarefa", {
                  issueId,
                  error: errorName(error),
                }),
              onProcessingError: (error) =>
                log("error", "revisão do PR não processada; entrega marcada como failed", {
                  deliveryRowId: (job.data as { deliveryRowId?: unknown })?.deliveryRowId,
                  error: errorName(error),
                }),
            },
            job.data,
            { lastAttempt },
          );
        }
        if (job.name === WEBHOOK_EVENTS_JOB) {
          return processWebhookEvents(
            {
              db: deps.db,
              enqueueIssueSync: deps.enqueueIssueSync,
              intakeIssue: (data, context) => intakeIssueByKey(intakeDeps, data, context),
              onEnqueueError: (issueId, error) =>
                log("error", "falha ao enfileirar a sincronização da tarefa", {
                  issueId,
                  error: errorName(error),
                }),
              onProcessingError: (error) =>
                log("error", "entrega de webhook não processada; marcada como failed", {
                  deliveryRowId: (job.data as { deliveryRowId?: unknown })?.deliveryRowId,
                  error: errorName(error),
                }),
            },
            job.data,
            { lastAttempt },
          );
        }
        if (job.name === SPEC_GENERATING_TIMEOUT_JOB) {
          const summary = await timeOutSpecGenerating(
            {
              db: deps.db,
              enqueueIssueSync: deps.enqueueIssueSync,
              timeoutMs: deps.specGeneratingTimeoutMs,
              onError: (ref, error) =>
                log("error", "falha no timeout de spec_generating", {
                  issueId: ref.issueId,
                  error: errorName(error),
                }),
            },
            job.data ?? {},
          );
          log("info", "timeout de spec_generating", { ...summary });
          return summary;
        }
        if (job.name === ISSUE_SYNC_SWEEP_JOB) {
          const summary = await sweepPendingIssueSync(deps);
          log("info", "varredura das sincronizações pendentes", { ...summary });
          return summary;
        }
        if (job.name === WEBHOOK_DELIVERIES_PURGE_JOB) {
          const summary = await purgeWebhookDeliveries(deps);
          log("info", "retenção das entregas de webhook", { ...summary });
          return summary;
        }
        log("warn", "job desconhecido na fila", { queue: WORKFLOW_QUEUE, job: job.name });
      },
    },
    {
      // Fila própria da validação de conflito (feature 011; ADR-0014): o dev espera a resposta, e na fila
      // `rules` ela ficaria atrás das varreduras de consistência. Sem job agendado: só roda a pedido da API.
      name: CONFLICTS_QUEUE,
      concurrency: 4,
      processor: async (job) => {
        if (job.name !== RULE_CONFLICT_JOB) {
          log("warn", "job desconhecido na fila", { queue: CONFLICTS_QUEUE, job: job.name });
          return;
        }
        const result = await processRuleConflict(
          {
            db: deps.db,
            judge: deps.specConflict,
            feedbackJudge: deps.feedbackConflict,
            embedder: deps.embedder,
            cache: deps.ruleConflictCache,
            cacheTtlSeconds: deps.ruleConflictCacheTtlSeconds,
            onCacheError: (error) =>
              log("warn", "cache do veredito de conflito indisponível", {
                error: errorName(error),
              }),
          },
          job.data,
        );
        // Só o resultado e a contagem: o texto e as explicações são conteúdo do tenant.
        log("info", "validação de conflito", {
          status: result.status,
          conflicts: result.status === "ok" ? result.conflicts.length : 0,
          documentConflicts: result.status === "ok" ? (result.documentConflicts?.length ?? 0) : 0,
          scopeChange: result.status === "ok" ? (result.scopeChange?.detected ?? false) : false,
        });
        return result;
      },
    },
  ];
}
