// Execuções dos quality gates (feature 013). Toda função recebe a transação de `withTenant`. A tabela é somente
// inserção: quem decide a iteração lê o que foi gravado (`decideGateRound`, em packages/domain).
import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { gateRuns } from "../schema/gates.js";

export type GateRunRow = typeof gateRuns.$inferSelect;
export type GateRunInsert = Omit<GateRunRow, "createdAt">;

/** Grava o resultado; `null` = este gate já foi registrado para este commit nesta iteração. */
export async function insertGateRun(tx: Tx, values: GateRunInsert): Promise<GateRunRow | null> {
  const [row] = await tx.insert(gateRuns).values(values).onConflictDoNothing().returning();
  return row ?? null;
}

/** Execuções da tarefa em ordem de gravação, com filtro opcional de ciclo e iteração. */
export async function listGateRuns(
  tx: Tx,
  issueId: string,
  filter: { cycle?: number; iteration?: number } = {},
): Promise<GateRunRow[]> {
  return tx
    .select()
    .from(gateRuns)
    .where(
      and(
        eq(gateRuns.issueId, issueId),
        filter.cycle === undefined ? undefined : eq(gateRuns.cycle, filter.cycle),
        filter.iteration === undefined ? undefined : eq(gateRuns.iteration, filter.iteration),
      ),
    )
    .orderBy(asc(gateRuns.createdAt), asc(gateRuns.id));
}
