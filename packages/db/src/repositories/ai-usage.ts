// Consumo da IA do servidor (ADR-0007, D9). Somente inserção: toda chamada à Claude API ou à Voyage grava
// uma linha, na mesma transação do resultado que ela produziu.
import { asc } from "drizzle-orm";
import type { Tx } from "../client.js";
import { aiUsageRecords } from "../schema/ai.js";

export type AiUsageRow = typeof aiUsageRecords.$inferSelect;
export type AiOperationValue = AiUsageRow["operation"];

export async function insertAiUsage(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    issueId?: string | null;
    operation: AiOperationValue;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
  },
): Promise<void> {
  await tx.insert(aiUsageRecords).values({ ...values, issueId: values.issueId ?? null });
}

/** Consumo do tenant corrente, do mais antigo para o mais novo. */
export async function listAiUsage(tx: Tx): Promise<AiUsageRow[]> {
  return tx
    .select()
    .from(aiUsageRecords)
    .orderBy(asc(aiUsageRecords.createdAt), asc(aiUsageRecords.id));
}
