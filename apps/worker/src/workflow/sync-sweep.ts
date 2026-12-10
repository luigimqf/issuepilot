// Job `issues.sync.sweep` (feature 009; a cada 10 minutos): a API enfileira a sincronização depois do commit
// e, se o Redis falhar nessa hora, a tarefa fica `pending` sem job. A varredura reenfileira as tarefas
// `pending` sem mudança há mais de 15 minutos, de todos os tenants (função SECURITY DEFINER que devolve só
// ids). O id do job é um por tarefa: a que já tem job esperando nova tentativa não ganha outro.
import type { DbClient } from "@issue-pilot/db";
import { ISSUE_SYNC_STALE_MS, type IssueSyncJobData } from "@issue-pilot/domain";

export interface SyncSweepDeps {
  db: Pick<DbClient, "listIssuesPendingSync">;
  enqueueIssueSync: (job: IssueSyncJobData) => Promise<void>;
  now?: () => Date;
}

export async function sweepPendingIssueSync(
  deps: SyncSweepDeps,
): Promise<{ requeued: number; errors: number }> {
  const now = deps.now ?? (() => new Date());
  const pending = await deps.db.listIssuesPendingSync(
    new Date(now().getTime() - ISSUE_SYNC_STALE_MS),
  );
  const summary = { requeued: 0, errors: 0 };
  for (const ref of pending) {
    try {
      await deps.enqueueIssueSync(ref);
      summary.requeued += 1;
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}
