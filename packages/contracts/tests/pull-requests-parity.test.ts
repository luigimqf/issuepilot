import { describe, expect, it } from "vitest";
import { loadOpenApi, type OpenApiOperation } from "../scripts/openapi.js";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (PR, checkpoint 3 e revisão,
// feature 014).

const PR = "/issues/{issueKey}/pull-request";
const CONTEXT = "/issues/{issueKey}/pull-request/context";
const APPROVALS = "/issues/{issueKey}/approvals";

const pairs: ParityPair[] = [
  ["#/components/schemas/PullRequest", contracts.pullRequestSchema, "output"],
  ["#/components/schemas/PullRequestInput", contracts.pullRequestInputSchema, "input"],
  [body(PR, "post"), contracts.pullRequestInputSchema, "input"],
  [ok(PR, "get"), contracts.pullRequestSchema, "output"],
  [ok(PR, "post", "200"), contracts.pullRequestSchema, "output"],
  [ok(PR, "post", "201"), contracts.pullRequestSchema, "output"],
  ["#/components/schemas/PullRequestContext", contracts.pullRequestContextSchema, "output"],
  [ok(CONTEXT, "get"), contracts.pullRequestContextSchema, "output"],
  [body(APPROVALS, "post"), contracts.approvalInputSchema, "input"],
  [
    "#/components/schemas/IssueDetail/properties/pullRequest",
    contracts.issueDetailSchema.shape.pullRequest,
    "output",
  ],
];

const doc = loadOpenApi();
const operation = (path: string, method: "get" | "post") =>
  doc.paths[path]?.[method] as OpenApiOperation;

describe("paridade Zod ↔ OpenAPI (PR e revisão, feature 014)", () => {
  it.each(pairs)("%s", expectParity);

  it("as rotas declaram as respostas do contrato", () => {
    const expectStatuses = (op: OpenApiOperation, statuses: string[]) => {
      for (const status of statuses) expect(op.responses[status], status).toBeDefined();
    };
    expectStatuses(operation(PR, "get"), ["200", "401", "404"]);
    expectStatuses(operation(PR, "post"), [
      ...["200", "201", "400", "401", "403", "404", "409", "424", "503"],
    ]);
    expectStatuses(operation(CONTEXT, "get"), ["200", "401", "403", "404", "409"]);
    expectStatuses(operation(APPROVALS, "post"), ["200", "400", "401", "403", "404", "409", "424"]);
  });

  it("a aprovação aceita os três checkpoints", () => {
    const input = contracts.approvalInputSchema;
    for (const checkpoint of ["plan", "implementation", "pull_request"]) {
      expect(input.safeParse({ checkpoint, specVersion: 2 }).success, checkpoint).toBe(true);
    }
    expect(input.safeParse({ checkpoint: "merge", specVersion: 2 }).success).toBe(false);
    expect(input.safeParse({ checkpoint: "plan", specVersion: 0 }).success).toBe(false);
  });

  it("os estados do PR são os do contrato", () => {
    const schema = doc.components.schemas.PullRequest as unknown as {
      properties: { state: { enum: string[] } };
    };
    expect([...contracts.PULL_REQUEST_STATES]).toEqual(schema.properties.state.enum);
  });

  it("título e descrição não podem ser vazios", () => {
    const input = contracts.pullRequestInputSchema;
    const valid = { title: "PAG-42: Pix", body: "Resumo", headBranch: "feat/PAG-42-pix" };
    expect(input.safeParse(valid).success).toBe(true);
    expect(input.safeParse({ ...valid, title: "" }).success).toBe(false);
    expect(input.safeParse({ ...valid, body: "" }).success).toBe(false);
    expect(input.safeParse({ ...valid, title: "x".repeat(257) }).success).toBe(false);
  });

  it("o feedback pendente diz de quem veio", () => {
    const pending = contracts.pendingFeedbackSchema.shape;
    expect(pending.source).toBeDefined();
    expect(pending.reviewerLogin).toBeDefined();
  });
});
