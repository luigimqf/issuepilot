// Feature 008: a API enfileira a checagem `CLAUDE.md` × regra para o worker (BullMQ), com espera.
import { Logger } from "@nestjs/common";
import { CLAUDE_MD_CONSISTENCY_CHECK_JOB } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { BullClaudeMdConsistencyQueue, type JobQueue } from "../src/infra/queues.js";

const job = () => ({ tenantId: uuidv7(), repositoryId: uuidv7() });

describe("BullClaudeMdConsistencyQueue (fila simulada)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("o job é um por repositório, com a espera configurada e 3 tentativas", async () => {
    const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = [];
    const queue: JobQueue<{ tenantId: string; repositoryId: string }> = {
      add: async (name, data, opts) => {
        added.push({ name, data, opts: opts as Record<string, unknown> });
      },
    };
    const data = job();
    await new BullClaudeMdConsistencyQueue(() => queue, 60_000).enqueue(data);
    expect(added).toHaveLength(1);
    expect(added[0]!.name).toBe(CLAUDE_MD_CONSISTENCY_CHECK_JOB);
    expect(added[0]!.data).toEqual(data);
    expect(added[0]!.opts).toMatchObject({
      jobId: `claude-md-consistency_repo_${data.repositoryId}`,
      delay: 60_000,
      attempts: 3,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it("erro ao enfileirar é engolido e logado sem a mensagem do erro", async () => {
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const queue: JobQueue<{ tenantId: string; repositoryId: string }> = {
      add: async () => {
        throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
      },
    };
    const data = job();
    await expect(
      new BullClaudeMdConsistencyQueue(() => queue, 0).enqueue(data),
    ).resolves.toBeUndefined();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(data.repositoryId);
    expect(logged[0]).not.toContain("senha-secreta");
  });
});

describe("CLAUDE_MD_CONSISTENCY_DELAY_MS", () => {
  const base = { DATABASE_URL: "postgresql://x" };

  it("padrão de 60 s; 0 desliga a espera; valor inválido impede a subida", () => {
    expect(loadConfig(base).claudeMdConsistencyDelayMs).toBe(60_000);
    expect(
      loadConfig({ ...base, CLAUDE_MD_CONSISTENCY_DELAY_MS: "0" }).claudeMdConsistencyDelayMs,
    ).toBe(0);
    expect(() => loadConfig({ ...base, CLAUDE_MD_CONSISTENCY_DELAY_MS: "-1" })).toThrow(
      /CLAUDE_MD_CONSISTENCY_DELAY_MS/,
    );
  });
});
