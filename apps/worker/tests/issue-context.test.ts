// Feature 011 (ADR-0014): o job `issue.context` relê a tarefa no Jira para o contexto da spec. Só lê:
// descrição e comentários, com os segredos redigidos e os limites aplicados; não grava nada.
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { ISSUE_CONTEXT_LIMITS, SECRET_PLACEHOLDER } from "@issue-pilot/domain";
import { createIntegrationProviders, type IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { processIssueContext } from "../src/specs/issue-context.js";
import {
  eventsOf,
  findIssue,
  seedWorkflowIssue,
  seedWorkflowTenant,
  testVault,
  trackerIssue,
  type SeedContext,
  type WorkflowTenant,
} from "./workflow-helpers.js";

let db: DbClient;
let providers: IntegrationProviders;
let ctx: SeedContext;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  ctx = { db, providers, vault: testVault() };
});

afterAll(() => db.close());

const SECRET = "ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ";

function comment(t: WorkflowTenant, key: string, body: string, author: string, createdAt: string) {
  providers.fake!.state.comments.push({
    siteId: t.siteId,
    key,
    id: uuidv7(),
    body,
    author,
    createdAt: new Date(createdAt),
  });
}

describe("issue.context", () => {
  it("devolve a descrição e os comentários, do mais novo ao mais antigo, sem gravar nada", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    trackerIssue(ctx, t, issue.externalKey).description =
      "## Contexto\n\nPagar com Pix.\n\n## Critérios de aceite\n\n- Gera o QR Code.";
    comment(t, issue.externalKey, "Primeiro.", "PO Bia", "2026-12-09T12:00:00.000Z");
    comment(t, issue.externalKey, "O prazo mudou.", "PO Bia", "2026-12-10T12:00:00.000Z");
    const before = await findIssue(ctx, t, issue.id);

    const result = await processIssueContext(
      { ...ctx },
      { tenantId: t.tenantId, issueId: issue.id },
    );
    expect(result).toEqual({
      status: "ok",
      description: "## Contexto\n\nPagar com Pix.\n\n## Critérios de aceite\n\n- Gera o QR Code.",
      comments: [
        { author: "PO Bia", body: "O prazo mudou.", createdAt: "2026-12-10T12:00:00.000Z" },
        { author: "PO Bia", body: "Primeiro.", createdAt: "2026-12-09T12:00:00.000Z" },
      ],
    });
    // Só leitura: a tarefa não muda e nenhum evento é gravado.
    expect(await findIssue(ctx, t, issue.id)).toEqual(before);
    expect(await eventsOf(ctx, t, "issue.transitioned", issue.id)).toEqual([]);
  });

  it("depois do prazo da API (expiresAt), não lê o Jira: ninguém espera o resultado", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    trackerIssue(ctx, t, issue.externalKey).description = "## Contexto\n\nPagar com Pix.";
    const data = { tenantId: t.tenantId, issueId: issue.id, expiresAt: 1_000 };
    const getIssue = vi.spyOn(providers.fake!.state.issues, "get");

    expect(await processIssueContext({ ...ctx, now: () => new Date(1_001) }, data)).toEqual({
      status: "tracker_unavailable",
    });
    expect(getIssue).not.toHaveBeenCalled();
    // No prazo, o mesmo job lê a tarefa.
    expect((await processIssueContext({ ...ctx, now: () => new Date(1_000) }, data)).status).toBe(
      "ok",
    );
  });

  it("segredos da descrição e dos comentários saem redigidos", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    trackerIssue(ctx, t, issue.externalKey).description = `Use o token ${SECRET} para testar.`;
    comment(t, issue.externalKey, `senha: SuperSecreta123!`, "Dev", "2026-12-10T12:00:00.000Z");
    const result = await processIssueContext(
      { ...ctx },
      { tenantId: t.tenantId, issueId: issue.id },
    );
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain("SuperSecreta123!");
    expect(result).toMatchObject({
      status: "ok",
      description: `Use o token ${SECRET_PLACEHOLDER} para testar.`,
      comments: [{ body: `senha: ${SECRET_PLACEHOLDER}` }],
    });
  });

  it("no máximo 50 comentários, cada um cortado em 20 000 caracteres", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    for (let index = 0; index < ISSUE_CONTEXT_LIMITS.comments + 5; index += 1) {
      const minute = String(index).padStart(2, "0");
      comment(t, issue.externalKey, `c${index}`, "Dev", `2026-12-10T12:${minute}:00.000Z`);
    }
    comment(t, issue.externalKey, "x".repeat(30_000), "Dev", "2026-12-11T00:00:00.000Z");
    const result = await processIssueContext(
      { ...ctx },
      { tenantId: t.tenantId, issueId: issue.id },
    );
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.comments).toHaveLength(ISSUE_CONTEXT_LIMITS.comments);
    expect(result.comments[0]!.body).toHaveLength(ISSUE_CONTEXT_LIMITS.commentBody);
    // Os mais antigos ficam de fora.
    expect(result.comments.map((c) => c.body)).not.toContain("c0");
    expect(result.comments.at(-1)!.body).toBe("c6");
  });

  it("segredo que atravessa o limite de 20 000 caracteres sai redigido (a varredura vem antes do corte)", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = await seedWorkflowIssue(ctx, t, "ready");
    const keyBody = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC".repeat(10);
    const pem = `-----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END PRIVATE KEY-----`;
    // A chave começa 100 caracteres antes do limite: o `-----END …-----` fica depois do corte.
    const padding = "a".repeat(ISSUE_CONTEXT_LIMITS.commentBody - 100);
    const token = `${"b ".repeat((ISSUE_CONTEXT_LIMITS.commentBody - 20) / 2)}${SECRET}`;
    comment(t, issue.externalKey, `${padding}${pem} fim`, "Dev", "2026-12-10T12:00:00.000Z");
    comment(t, issue.externalKey, token, "Dev", "2026-12-10T12:01:00.000Z");
    const result = await processIssueContext(
      { ...ctx },
      { tenantId: t.tenantId, issueId: issue.id },
    );
    if (result.status !== "ok") throw new Error(result.status);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("BEGIN PRIVATE KEY");
    expect(serialized).not.toContain("MIIEvQIBADANBgkq");
    expect(serialized).not.toContain("ghp_abcdefghij");
    for (const item of result.comments) {
      expect(item.body.length).toBeLessThanOrEqual(ISSUE_CONTEXT_LIMITS.commentBody);
    }
  });

  it("tarefa que não existe mais no Jira, ou desconhecida no banco: not_found", async () => {
    const t = await seedWorkflowTenant(ctx);
    const gone = await seedWorkflowIssue(ctx, t, "ready", { tracker: null });
    expect(
      await processIssueContext({ ...ctx }, { tenantId: t.tenantId, issueId: gone.id }),
    ).toEqual({
      status: "not_found",
    });
    expect(
      await processIssueContext({ ...ctx }, { tenantId: t.tenantId, issueId: uuidv7() }),
    ).toEqual({
      status: "not_found",
    });
  });

  it("Jira fora do ar, credencial revogada ou integração desconectada: tracker_unavailable", async () => {
    for (const scenario of ["unavailable", "revoked", null]) {
      const t = await seedWorkflowTenant(ctx, scenario);
      const issue = await seedWorkflowIssue(ctx, t, "ready");
      expect(
        await processIssueContext({ ...ctx }, { tenantId: t.tenantId, issueId: issue.id }),
        String(scenario),
      ).toEqual({ status: "tracker_unavailable" });
    }
  });

  it("tarefa de outro tenant não é lida", async () => {
    const [acme, globex] = [await seedWorkflowTenant(ctx), await seedWorkflowTenant(ctx)];
    const issue = await seedWorkflowIssue(ctx, acme, "ready");
    expect(
      await processIssueContext({ ...ctx }, { tenantId: globex.tenantId, issueId: issue.id }),
    ).toEqual({ status: "not_found" });
  });

  it.each([null, "x", {}, { tenantId: "t", issueId: "i" }, { tenantId: uuidv7() }])(
    "dados inválidos (%j) terminam como not_found, sem chamar o Jira",
    async (data) => {
      expect(await processIssueContext({ ...ctx }, data as never)).toEqual({ status: "not_found" });
    },
  );
});
