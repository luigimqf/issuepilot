// Feature 011 (ADR-0014): o job de espera que termina depois do prazo sai do Redis (carrega conteúdo do tenant).
import { ISSUE_CONTEXT_JOB, ISSUE_SYNC_JOB, RULE_CONFLICT_JOB } from "@issue-pilot/domain";
import { describe, expect, it, vi } from "vitest";
import { removeAbandonedSpecJob } from "../src/specs/abandoned-jobs.js";

const job = (name: string, data: unknown) => ({ name, data, remove: vi.fn(async () => {}) });

describe("job de espera vencido", () => {
  it("contexto e conflito que terminam depois do prazo são apagados", async () => {
    for (const name of [ISSUE_CONTEXT_JOB, RULE_CONFLICT_JOB]) {
      const late = job(name, { tenantId: "t", expiresAt: 1_000 });
      expect(await removeAbandonedSpecJob(late, 1_001)).toBe(true);
      expect(late.remove).toHaveBeenCalledOnce();
    }
  });

  it("no prazo, a API ainda vai ler o resultado (e apagar): o worker não mexe", async () => {
    const onTime = job(RULE_CONFLICT_JOB, { expiresAt: 1_000 });
    expect(await removeAbandonedSpecJob(onTime, 1_000)).toBe(false);
    expect(onTime.remove).not.toHaveBeenCalled();
  });

  it("outros jobs, job sem prazo, dados fora do formato ou job ausente: nada", async () => {
    const others = [
      job(ISSUE_SYNC_JOB, { expiresAt: 1 }),
      job(ISSUE_CONTEXT_JOB, { tenantId: "t" }),
      job(RULE_CONFLICT_JOB, null),
    ];
    for (const other of others) {
      expect(await removeAbandonedSpecJob(other, 2_000)).toBe(false);
      expect(other.remove).not.toHaveBeenCalled();
    }
    expect(await removeAbandonedSpecJob(undefined, 2_000)).toBe(false);
  });
});
