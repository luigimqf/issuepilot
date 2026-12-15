// Feature 011 (P1): `POST /rule-conflict-checks`, a pré-checagem que o `rule-guardian` do plugin chama antes do
// `save_spec`. O julgamento roda no worker (ADR-0014); aqui a fila é simulada e o teste diz o veredito.
import { ruleConflictCheckSchema, SPEC_MESSAGES } from "@issue-pilot/contracts";
import type { IssueRow } from "@issue-pilot/db";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, createTestApp, issueCliToken, type TestApp } from "./helpers.js";
import {
  apiConflict,
  conflictOf,
  generating,
  healthyTenant,
  linkRepository,
  resetQueue,
  reviewed,
  type SpecFixture,
} from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetQueue(t));

const check = (f: SpecFixture, body: Record<string, unknown>, token = f.dev) =>
  call(t.baseUrl, "POST", "/rule-conflict-checks", { token, body });

const input = (f: SpecFixture, issue: IssueRow, overrides: Record<string, unknown> = {}) => ({
  issueKey: issue.externalKey,
  repositoryId: f.repositoryId,
  subject: "spec",
  text: "# Spec",
  ...overrides,
});

describe("POST /rule-conflict-checks", () => {
  it("ok, warning e conflict conforme a severidade; o worker recebe a tarefa, o repositório e o texto", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const none = await check(f, input(f, issue));
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(ruleConflictCheckSchema.parse(none.body)).toEqual({
      verdict: "ok",
      conflicts: [],
      // Com `subject: spec` não há mudança de escopo a detectar.
      scopeChange: { detected: false, affectedAcceptanceCriteria: [], explanation: null },
    });
    expect(t.workflowQueue.conflictChecks).toEqual([
      {
        tenantId: f.tenant.id,
        issueId: issue.id,
        repositoryId: f.repositoryId,
        subject: "spec",
        text: "# Spec",
      },
    ]);
    t.workflowQueue.conflictResult = { status: "ok", conflicts: [conflictOf(f, "warning")] };
    expect((await check(f, input(f, issue))).body).toMatchObject({ verdict: "warning" });
    t.workflowQueue.conflictResult = { status: "ok", conflicts: [conflictOf(f, "info")] };
    expect((await check(f, input(f, issue))).body).toMatchObject({ verdict: "ok" });
    t.workflowQueue.conflictResult = {
      status: "ok",
      conflicts: [conflictOf(f, "warning"), conflictOf(f, "blocker")],
    };
    const blocked = ruleConflictCheckSchema.parse((await check(f, input(f, issue))).body);
    expect(blocked.verdict).toBe("conflict");
    expect(blocked.conflicts).toEqual([
      apiConflict(conflictOf(f, "warning")),
      apiConflict(conflictOf(f, "blocker")),
    ]);
    expect(blocked.scopeChange.detected).toBe(false);
  });

  it("vale em qualquer estado da tarefa, com o assunto feedback e com token de CLI e o header do agente", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f, { state: "spec_review" });
    const cli = await issueCliToken(t.baseUrl, f.dev);
    const res = await call(t.baseUrl, "POST", "/rule-conflict-checks", {
      token: cli.token,
      headers: { "x-issue-pilot-agent": "rule-guardian" },
      body: input(f, issue, { subject: "feedback", text: "usar fila em vez de cron" }),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(t.workflowQueue.conflictChecks[0]).toMatchObject({
      subject: "feedback",
      text: "usar fila em vez de cron",
    });
  });

  it("400 de entrada; 403 sem pipeline.execute; 404 de tarefa ou repositório; 409 de repositório de outro projeto", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    expect((await check(f, input(f, issue, { text: "" }))).status).toBe(400);
    expect((await check(f, input(f, issue, { text: "x".repeat(100_001) }))).status).toBe(400);
    expect((await check(f, input(f, issue, { subject: "outro" }))).status).toBe(400);
    expect((await check(f, input(f, issue, { repositoryId: undefined }))).status).toBe(400);
    expect(
      (await call(t.baseUrl, "POST", "/rule-conflict-checks", { body: input(f, issue) })).status,
    ).toBe(401);
    expect((await check(f, input(f, issue), f.tenant.users.po!.token)).status).toBe(403);
    expect((await check(f, input(f, issue), f.tenant.users.auditor!.token)).status).toBe(403);
    expect((await check(f, input(f, issue), f.tenant.users.devCrm!.token)).status).toBe(404);
    expect((await check(f, input(f, issue, { issueKey: "PAG-999999" }))).status).toBe(404);
    expect((await check(f, input(f, issue, { issueKey: "não é chave" }))).status).toBe(404);
    expect((await check(f, input(f, issue, { repositoryId: uuidv7() }))).status).toBe(404);
    const crm = await linkRepository(t, f.tenant, "CRM", "acme/checkout");
    const res = await check(f, input(f, issue, { repositoryId: crm }));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "CONFLICT",
      message: SPEC_MESSAGES.repositoryOfAnotherProject(issue.externalKey),
    });
    expect(t.workflowQueue.conflictChecks).toEqual([]);
  });

  it("503 quando a validação não respondeu (prazo, fila fora ou IA indisponível)", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    for (const status of ["timeout", "unavailable"] as const) {
      t.workflowQueue.conflictResult = { status };
      const res = await check(f, input(f, issue));
      expect(res.status, status).toBe(503);
      expect(res.body).toEqual({
        code: "SERVICE_UNAVAILABLE",
        message:
          "Não foi possível validar a spec contra as regras agora. Tente de novo em instantes.",
      });
    }
  });

  it("subject feedback: devolve também o conflito com documento (como blocker) e a mudança de escopo (feature 012)", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f);
    const documentId = "0190a000-0000-7000-8000-000000000001";
    const documentVersionId = "0190a000-0000-7000-8000-000000000002";
    t.workflowQueue.conflictResult = {
      status: "ok",
      conflicts: [conflictOf(f, "warning")],
      documentConflicts: [
        {
          documentId,
          documentVersionId,
          title: "politica-lgpd.pdf",
          version: 2,
          explanation: "O documento proíbe enviar CPF a terceiros.",
        },
      ],
      scopeChange: {
        detected: true,
        affectedAcceptanceCriteria: ["AC-2"],
        explanation: "Remove o AC-2.",
      },
    };
    const res = await call(t.baseUrl, "POST", "/rule-conflict-checks", {
      token: f.dev,
      body: {
        issueKey: issue.externalKey,
        repositoryId: f.repositoryId,
        subject: "feedback",
        text: "enviar o CPF a um serviço externo",
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = ruleConflictCheckSchema.parse(res.body);
    // O documento conta como blocker: o veredito é `conflict`, mesmo com a regra sendo só de aviso.
    expect(body.verdict).toBe("conflict");
    expect(body.conflicts).toEqual([
      apiConflict(conflictOf(f, "warning")),
      {
        source: "document",
        ruleVersionId: null,
        ruleTitle: null,
        ruleVersion: null,
        document: { documentId, documentVersionId, title: "politica-lgpd.pdf", version: 2 },
        severity: "blocker",
        explanation: "O documento proíbe enviar CPF a terceiros.",
      },
    ]);
    expect(body.scopeChange).toEqual({
      detected: true,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "Remove o AC-2.",
    });
    // A checagem só confere: nada é registrado como feedback.
    const listed = await call<{ data: unknown[] }>(
      t.baseUrl,
      "GET",
      `/issues/${issue.externalKey}/feedback`,
      { token: f.dev },
    );
    expect(listed.body.data).toEqual([]);
  });
});
