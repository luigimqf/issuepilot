import { describe, expect, it } from "vitest";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (spec e checkpoint 1,
// feature 011).

const pairs: ParityPair[] = [
  ["#/components/schemas/PlanTask", contracts.planTaskSchema, "output"],
  ["#/components/schemas/SpecVersion", contracts.specVersionSchema, "output"],
  ["#/components/schemas/Spec", contracts.specSchema, "output"],
  [ok("/issues/{issueKey}/spec", "get"), contracts.specSchema, "output"],
  [ok("/issues/{issueKey}/spec/versions", "post", "201"), contracts.specSchema, "output"],
  [ok("/issues/{issueKey}/spec/versions/{version}", "get"), contracts.specVersionSchema, "output"],
  [body("/issues/{issueKey}/spec/versions", "post"), contracts.specVersionInputSchema, "input"],
  [body("/rule-conflict-checks", "post"), contracts.ruleConflictCheckInputSchema, "input"],
  [ok("/rule-conflict-checks", "post"), contracts.ruleConflictCheckSchema, "output"],
  ["#/components/schemas/RuleConflict", contracts.ruleConflictSchema, "output"],
  ["#/components/schemas/IssueContext", contracts.issueContextSchema, "output"],
  // `feedback` e `pullRequest` ainda não têm schema Zod (012 e 014): só a spec entra na paridade.
  ["#/components/schemas/IssueDetail/properties/spec", contracts.issueDetailSchema.shape.spec, "output"],
];

const operation = (path: string, method: "get" | "post") =>
  loadOpenApi().paths[path]?.[method] as OpenApiOperation;

describe("paridade Zod ↔ OpenAPI (spec e checkpoint 1, feature 011)", () => {
  it.each(pairs)("%s", expectParity);

  it("a query do contexto exige o repositório e aceita a versão do plugin", () => {
    const repositoryId = "018f4e7a-0000-7000-8000-000000000001";
    expect(contracts.issueContextQuerySchema.safeParse({ repositoryId }).success).toBe(true);
    expect(
      contracts.issueContextQuerySchema.safeParse({ repositoryId, pluginVersion: "0.5.0" }).success,
    ).toBe(true);
    expect(contracts.issueContextQuerySchema.safeParse({}).success).toBe(false);
    const { parameters } = operation("/issues/{issueKey}/context", "get") as unknown as {
      parameters: Array<{ name?: string; required?: boolean }>;
    };
    expect(parameters.find((p) => p.name === "repositoryId")?.required).toBe(true);
    expect(parameters.find((p) => p.name === "pluginVersion")).toBeDefined();
  });

  it("a aprovação só aceita o checkpoint do plano até as features 013 e 014", () => {
    const input = contracts.approvalInputSchema;
    expect(input.safeParse({ checkpoint: "plan", specVersion: 2 }).success).toBe(true);
    expect(input.safeParse({ checkpoint: "implementation", specVersion: 2 }).success).toBe(false);
    expect(input.safeParse({ checkpoint: "pull_request", specVersion: 2 }).success).toBe(false);
    expect(input.safeParse({ checkpoint: "plan", specVersion: 0 }).success).toBe(false);
  });

  it("códigos AC-n e T-n sem zero à esquerda, iguais no Zod e no contrato", () => {
    const ac = new RegExp(contracts.ACCEPTANCE_CRITERION_CODE_PATTERN);
    const taskCode = new RegExp(contracts.PLAN_TASK_CODE_PATTERN);
    for (const code of ["AC-1", "AC-10", "AC-100"]) expect(ac.test(code), code).toBe(true);
    for (const code of ["AC-0", "AC-01", "AC-", "AC-1a"]) expect(ac.test(code), code).toBe(false);
    for (const code of ["T-1", "T-20"]) expect(taskCode.test(code), code).toBe(true);
    for (const code of ["T-0", "T-01", "T-007"]) expect(taskCode.test(code), code).toBe(false);
    const input = loadOpenApi().components.schemas.SpecVersionInput as unknown as {
      properties: {
        acceptanceCriteria: { items: { properties: { code: { pattern: string } } } };
        planTasks: {
          items: {
            properties: {
              code: { pattern: string };
              coversAcceptanceCriteria: { items: { pattern: string } };
            };
          };
        };
      };
    };
    const { acceptanceCriteria, planTasks } = input.properties;
    expect(acceptanceCriteria.items.properties.code.pattern).toBe(
      contracts.ACCEPTANCE_CRITERION_CODE_PATTERN,
    );
    expect(planTasks.items.properties.code.pattern).toBe(contracts.PLAN_TASK_CODE_PATTERN);
    expect(planTasks.items.properties.coversAcceptanceCriteria.items.pattern).toBe(
      contracts.ACCEPTANCE_CRITERION_CODE_PATTERN,
    );
  });

  it("os limites do texto julgado são os mesmos na checagem e na spec", () => {
    expect(contracts.SPEC_LIMITS.contentMd).toBe(100_000);
    const text = "x".repeat(100_001);
    const base = {
      issueKey: "PAG-42",
      repositoryId: "018f4e7a-0000-7000-8000-000000000001",
      subject: "spec",
    };
    expect(contracts.ruleConflictCheckInputSchema.safeParse({ ...base, text }).success).toBe(false);
    expect(
      contracts.ruleConflictCheckInputSchema.safeParse({ ...base, text: "ok" }).success,
    ).toBe(true);
  });

  it("as rotas declaram as respostas do contrato", () => {
    const expectStatuses = (op: OpenApiOperation, statuses: string[]) => {
      for (const status of statuses) expect(op.responses[status], status).toBeDefined();
    };
    expectStatuses(operation("/issues/{issueKey}/context", "get"), [
      "200", "400", "401", "403", "404", "409", "422", "503",
    ]);
    expectStatuses(operation("/rule-conflict-checks", "post"), [
      "200", "400", "401", "403", "404", "409", "503",
    ]);
    expectStatuses(operation("/issues/{issueKey}/spec/versions", "post"), [
      "201", "400", "401", "403", "404", "409", "422", "503",
    ]);
    expectStatuses(operation("/issues/{issueKey}/approvals", "post"), [
      "200", "400", "401", "403", "404", "409",
    ]);
    expectStatuses(operation("/issues/{issueKey}/spec", "get"), ["200", "401", "404"]);
    expect(operation("/rule-conflict-checks", "post")["x-feature"]).toBe("011-spec-checkpoint1");
  });

  it("as seções obrigatórias da spec são as cinco do PRD", () => {
    expect([...contracts.SPEC_SECTION_TITLES]).toEqual([
      "Contexto",
      "Regras aplicáveis",
      "Design técnico",
      "Plano",
      "Histórico",
    ]);
  });
});
