// Job `issues.spec_generating.timeout` (feature 009; a cada 10 minutos): tarefa em `spec_generating` há mais
// de 2 h volta ao estado anterior (`ready`, `spec_review` ou `escalated`; sem estado anterior, `ready`), com
// `issue.transitioned` de ator `system` e motivo `timeout`. Salvar a spec tira a tarefa desse estado, então
// estar nele há 2 h é não ter salvado. Agendado, olha todos os tenants (função SECURITY DEFINER que devolve só
// ids); com `tenantId` no job, só aquele tenant (testes de aceite: o worker do e2e sobe sem os agendados).
import { issuesRepo, type DbClient, type IssueRef } from "@issue-pilot/db";
import {
  decideTransition,
  SPEC_GENERATING_TIMEOUT_MS,
  timeoutTarget,
  WORKFLOW_SYSTEM_ACTORS,
  type IssueSyncJobData,
  type SpecTimeoutJobData,
} from "@issue-pilot/domain";
import { isRecord, isUuid } from "./tracker.js";

export interface SpecTimeoutDeps {
  db: Pick<DbClient, "withTenant" | "listTimedOutSpecGenerating">;
  /** `restart`: o timeout é uma transição e recomeça a sincronização que esperava nova tentativa. */
  enqueueIssueSync: (job: IssueSyncJobData, options?: { restart?: boolean }) => Promise<void>;
  now?: () => Date;
  /** Tempo em `spec_generating` até o timeout (`SPEC_GENERATING_TIMEOUT_MINUTES`; padrão 2 h). */
  timeoutMs?: number;
  /** Falha inesperada numa tarefa (as outras continuam). */
  onError?: (ref: IssueRef, error: unknown) => void;
}

export interface SpecTimeoutSummary {
  timedOut: number;
  errors: number;
}

export async function timeOutSpecGenerating(
  deps: SpecTimeoutDeps,
  data: SpecTimeoutJobData = {},
): Promise<SpecTimeoutSummary> {
  // Job agendado chega sem dados (todos os tenants); com `tenantId`, só aquele tenant.
  const tenantId = isRecord(data) ? data.tenantId : undefined;
  if (tenantId !== undefined && !isUuid(tenantId)) {
    throw new Error("tenantId inválido no job de timeout.");
  }
  const now = deps.now ?? (() => new Date());
  const before = new Date(now().getTime() - (deps.timeoutMs ?? SPEC_GENERATING_TIMEOUT_MS));
  const refs: IssueRef[] = tenantId
    ? (
        await deps.db.withTenant(tenantId, (tx) => issuesRepo.listSpecGeneratingSince(tx, before))
      ).map((issueId) => ({ tenantId, issueId }))
    : await deps.db.listTimedOutSpecGenerating(before);

  const summary: SpecTimeoutSummary = { timedOut: 0, errors: 0 };
  for (const ref of refs) {
    try {
      const moved = await deps.db.withTenant(ref.tenantId, async (tx) => {
        const issue = await issuesRepo.findById(tx, ref.issueId);
        // Relida na transação: a spec pode ter sido salva entre a listagem e agora.
        if (!issue || issue.state !== "spec_generating" || issue.stateChangedAt >= before) {
          return false;
        }
        const to = timeoutTarget(issue.previousState);
        const decision = decideTransition({ from: issue.state, to, actor: { type: "system" } });
        if (!decision.ok) return false;
        const row = await issuesRepo.applyTransition(tx, {
          issue,
          to,
          effects: decision.effects,
          actor: { actorType: "system", actorId: WORKFLOW_SYSTEM_ACTORS.timeout },
          payload: { trigger: "timeout", reason: "timeout" },
        });
        return row !== null;
      });
      if (!moved) continue;
      summary.timedOut += 1;
      try {
        await deps.enqueueIssueSync(ref, { restart: true });
      } catch (error) {
        // A tarefa ficou `pending`: a varredura `issues.sync.sweep` a reenfileira.
        deps.onError?.(ref, error);
      }
    } catch (error) {
      summary.errors += 1;
      deps.onError?.(ref, error);
    }
  }
  return summary;
}
