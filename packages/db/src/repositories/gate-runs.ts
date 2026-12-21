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

/**
 * A execução que um evento `gate.recorded` descreve (feature 015): o evento só leva o gate, o ciclo, a
 * iteração e o commit, e o resumo com os achados fica aqui.
 */
export async function findGateRun(
  tx: Tx,
  key: {
    issueId: string;
    agent: GateRunRow["agent"];
    cycle: number;
    iteration: number;
    commitSha: string;
  },
): Promise<GateRunRow | null> {
  const [row] = await tx
    .select()
    .from(gateRuns)
    .where(
      and(
        eq(gateRuns.issueId, key.issueId),
        eq(gateRuns.agent, key.agent),
        eq(gateRuns.cycle, key.cycle),
        eq(gateRuns.iteration, key.iteration),
        eq(gateRuns.commitSha, key.commitSha),
      ),
    )
    .orderBy(asc(gateRuns.createdAt), asc(gateRuns.id))
    .limit(1);
  return row ?? null;
}
