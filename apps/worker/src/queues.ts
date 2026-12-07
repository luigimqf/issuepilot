import type { Processor } from "bullmq";
import type { RuleConsistencyJudge } from "@issue-pilot/ai";
import type { DbClient } from "@issue-pilot/db";
import {
  RULE_CONSISTENCY_CHECK_JOB,
  RULE_CONSISTENCY_SWEEP_JOB,
  RULES_QUEUE,
  type RuleConsistencyJobData,
} from "@issue-pilot/domain";
import type {
  CredentialVault,
  IntegrationProviders,
  RedisLockClient,
} from "@issue-pilot/integrations";
import { reconcileJiraWebhooks } from "./integrations/jira-webhooks-reconcile.js";
import { refreshDueJiraWebhooks } from "./integrations/jira-webhooks-refresh.js";
import { log } from "./logger.js";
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
}

export const INTEGRATIONS_QUEUE = "integrations";
export const JIRA_WEBHOOKS_REFRESH_JOB = "jira.webhooks.refresh";
export const JIRA_WEBHOOKS_RECONCILE_JOB = "jira.webhooks.reconcile";

/** Nunca a mensagem: erros do banco trazem parâmetros da consulta. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : "erro");

/**
 * Filas atendidas por este worker. Ingestão RAG, sincronização com o issue tracker e webhooks chegam com
 * as features 006, 009 e 014. A fila `rules` (feature 005) confere a consistência regra × regra.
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
  ];
}
