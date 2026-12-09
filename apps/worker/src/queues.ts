import type { Processor } from "bullmq";
import type { ClaudeMdRuleJudge, RuleConsistencyJudge, RuleSuggester } from "@issue-pilot/ai";
import type { DbClient } from "@issue-pilot/db";
import {
  CLAUDE_MD_CONSISTENCY_CHECK_JOB,
  KNOWLEDGE_INGEST_JOB,
  KNOWLEDGE_INGESTION_SWEEP_JOB,
  KNOWLEDGE_QUEUE,
  KNOWLEDGE_RULES_SUGGEST_JOB,
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_SWEEP_JOB,
  RULES_QUEUE,
  type ClaudeMdRuleJobData,
  type KnowledgeIngestJobData,
  type KnowledgeRulesSuggestJobData,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import type {
  CredentialVault,
  IntegrationProviders,
  RedisLockClient,
} from "@issue-pilot/integrations";
import type { DocumentStorage, Embedder } from "@issue-pilot/knowledge";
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

export interface QueueDefinition {
  name: string;
  processor: Processor;
  concurrency?: number;
  /** Jobs repetíveis da fila (`upsertJobScheduler`: idempotente a cada subida do worker). */
  schedulers?: Array<{ id: string; pattern: string; jobName: string }>;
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
}

export const INTEGRATIONS_QUEUE = "integrations";
export const JIRA_WEBHOOKS_REFRESH_JOB = "jira.webhooks.refresh";
export const JIRA_WEBHOOKS_RECONCILE_JOB = "jira.webhooks.reconcile";

/** Nunca a mensagem: erros do banco trazem parâmetros da consulta. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : "erro");

/**
 * Filas atendidas por este worker. Sincronização com o issue tracker e webhooks chegam com as features 009
 * e 014. A fila `rules` confere a consistência regra × regra (feature 005) e `CLAUDE.md` × regra (feature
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
  ];
}
