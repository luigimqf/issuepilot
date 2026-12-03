import type { Processor } from "bullmq";

export interface QueueDefinition {
  name: string;
  processor: Processor;
  concurrency?: number;
}

/**
 * Filas atendidas por este worker. Vazio no esqueleto: ingestão RAG, sincronização com o
 * issue tracker e webhooks chegam com as features 006, 009 e 014.
 */
export const queues: QueueDefinition[] = [];
