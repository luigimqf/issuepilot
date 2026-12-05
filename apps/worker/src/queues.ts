import type { Processor } from "bullmq";
import type { DbClient } from "@issue-pilot/db";
import type {
  CredentialVault,
  IntegrationProviders,
  RedisLockClient,
} from "@issue-pilot/integrations";
import { refreshDueJiraWebhooks } from "./integrations/jira-webhooks-refresh.js";
import { log } from "./logger.js";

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
}

export const INTEGRATIONS_QUEUE = "integrations";
export const JIRA_WEBHOOKS_REFRESH_JOB = "jira.webhooks.refresh";

/**
 * Filas atendidas por este worker. Ingestão RAG, sincronização com o issue tracker e webhooks chegam com
 * as features 006, 009 e 014.
 */
export function createQueues(deps: WorkerDeps): QueueDefinition[] {
  return [
    {
      name: INTEGRATIONS_QUEUE,
      // Diário, às 06:00 UTC (03:00 em São Paulo).
      schedulers: [
        { id: JIRA_WEBHOOKS_REFRESH_JOB, pattern: "0 6 * * *", jobName: JIRA_WEBHOOKS_REFRESH_JOB },
      ],
      processor: async (job) => {
        if (job.name !== JIRA_WEBHOOKS_REFRESH_JOB) {
          log("warn", "job desconhecido na fila", { queue: INTEGRATIONS_QUEUE, job: job.name });
          return;
        }
        const outcomes = await refreshDueJiraWebhooks(deps, (integrationId, error) =>
          // Nunca a mensagem: erros do banco trazem parâmetros da consulta.
          log("error", "falha inesperada ao renovar webhook do Jira", {
            integrationId,
            error: error instanceof Error ? error.name : "erro",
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
  ];
}
