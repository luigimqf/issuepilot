import { describe, expect, it } from "vitest";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (implementação e quality gates,
// feature 013).

const GATE_RUNS = "/issues/{issueKey}/gate-runs";
const PLAN_TASKS = "/issues/{issueKey}/plan-tasks/{code}";

const pairs: ParityPair[] = [
  ["#/components/schemas/GateRunInput", contracts.gateRunInputSchema, "input"],
  [body(GATE_RUNS, "post"), contracts.gateRunInputSchema, "input"],
  ["#/components/schemas/GateRun", contracts.gateRunSchema, "output"],
  [ok(GATE_RUNS, "get"), contracts.gateRunListSchema, "output"],
  [ok(GATE_RUNS, "post", "201"), contracts.gateRunRecordedSchema, "output"],
  [body(PLAN_TASKS, "patch"), contracts.planTaskChangeSchema, "input"],
  [ok(PLAN_TASKS, "patch"), contracts.planTaskSchema, "output"],
  [
    "#/components/schemas/IssueStatus/properties/lastGateRuns",
    contracts.issueStatusSchema.shape.lastGateRuns.unwrap(),
    "output",
  ],
  [
    "#/components/schemas/IssueStatus/properties/pendingGates",
    contracts.issueStatusSchema.shape.pendingGates.unwrap(),
    "output",
  ],
];

const doc = loadOpenApi();
const operation = (path: string, method: "get" | "post" | "patch") =>
  doc.paths[path]?.[method] as OpenApiOperation;

describe("paridade Zod ↔ OpenAPI (implementação e quality gates, feature 013)", () => {
  it.each(pairs)("%s", expectParity);

  it("as rotas declaram as respostas do contrato", () => {
    const expectStatuses = (op: OpenApiOperation, statuses: string[]) => {
      for (const status of statuses) expect(op.responses[status], status).toBeDefined();
    };
    expectStatuses(operation(GATE_RUNS, "get"), ["200", "400", "401", "404"]);
    expectStatuses(operation(GATE_RUNS, "post"), ["201", "400", "401", "403", "404", "409", "503"]);
    expectStatuses(operation(PLAN_TASKS, "patch"), ["200", "400", "401", "403", "404", "409"]);
    expectStatuses(operation("/issues/{issueKey}/transitions", "post"), ["200", "409", "422"]);
  });

  it("a ida a implementing exige repositório e branch, que não valem em outro destino", () => {
    const input = contracts.issueTransitionInputSchema;
    const repositoryId = "018f4e7a-0000-7000-8000-000000000001";
    const branchName = "feat/PAG-42-pix";
    expect(input.safeParse({ to: "implementing", repositoryId, branchName }).success).toBe(true);
    expect(input.safeParse({ to: "implementing" }).success).toBe(false);
    expect(input.safeParse({ to: "implementing", repositoryId }).success).toBe(false);
    expect(input.safeParse({ to: "spec_generating" }).success).toBe(true);
    expect(input.safeParse({ to: "quality_check", branchName }).success).toBe(false);
  });

  it("a branch da tarefa contém a chave dela, e não a de outra que começa igual", () => {
    const has = contracts.branchHasIssueKey;
    for (const branch of ["feat/PAG-42-pix", "PAG-42", "ana/pag-42_pix", "fix/PAG-42/pix"]) {
      expect(has(branch, "PAG-42"), branch).toBe(true);
    }
    for (const branch of ["feat/PAG-421-pix", "feat/XPAG-42", "main"]) {
      expect(has(branch, "PAG-42"), branch).toBe(false);
    }
  });

  it("a iteração em curso: a próxima em implementing, a aberta nos gates e depois deles", () => {
    const current = contracts.currentGateIteration;
    expect(current("spec_approved", 0)).toBe(1);
    expect(current("implementing", 0)).toBe(1);
    expect(current("implementing", 1)).toBe(2);
    expect(current("quality_check", 2)).toBe(2);
    expect(current("escalated", 3)).toBe(3);
    expect(current("impl_review", 1)).toBe(1);
    expect(current("ready", 0)).toBe(1);
  });
});
