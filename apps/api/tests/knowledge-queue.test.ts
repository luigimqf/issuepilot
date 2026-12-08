// T24 (feature 006): a API enfileira a ingestão de documentos para o worker (BullMQ).
import { Logger } from "@nestjs/common";
import { KNOWLEDGE_INGEST_JOB } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BullKnowledgeIngestionQueue, type JobQueue } from "../src/infra/queues.js";

const job = () => ({ tenantId: uuidv7(), documentId: uuidv7(), versionId: uuidv7() });
type Data = ReturnType<typeof job>;

describe("BullKnowledgeIngestionQueue (fila simulada)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("o job leva tenantId, documentId e versionId, com o id pela versão e 3 tentativas", async () => {
    const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = [];
    const queue: JobQueue<Data> = {
      add: async (name, data, opts) => {
        added.push({ name, data, opts: opts as Record<string, unknown> });
      },
    };
    const data = job();
    await new BullKnowledgeIngestionQueue(() => queue).enqueue(data);
    expect(added).toHaveLength(1);
    expect(added[0]!.name).toBe(KNOWLEDGE_INGEST_JOB);
    expect(added[0]!.data).toEqual(data);
    expect(added[0]!.opts).toMatchObject({
      jobId: `knowledge-ingest_${data.versionId}`,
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
    const queue: JobQueue<Data> = {
      add: async () => {
        throw new Error("connect ECONNREFUSED redis://usuario:senha-secreta@redis:6379");
      },
    };
    const data = job();
    await expect(
      new BullKnowledgeIngestionQueue(() => queue).enqueue(data),
    ).resolves.toBeUndefined();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(data.versionId);
    expect(logged[0]).not.toContain("senha-secreta");
    expect(logged[0]).not.toContain("ECONNREFUSED");
  });

  it("Redis que não responde: a requisição não fica presa e a fila é recriada no próximo envio", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const close = vi.fn(async () => {});
    const created: number[] = [];
    const stuck: JobQueue<Data> = { add: () => new Promise(() => {}), close };
    const ok: JobQueue<Data> = { add: async () => {} };
    const queue = new BullKnowledgeIngestionQueue(() => {
      created.push(created.length);
      return created.length === 1 ? stuck : ok;
    }, 20);
    await expect(queue.enqueue(job())).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    await queue.enqueue(job());
    expect(created).toHaveLength(2);
  });
});
