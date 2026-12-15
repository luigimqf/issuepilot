import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { body, expectParity, ok, type ParityPair } from "./parity.js";

// Paridade entre os schemas Zod de packages/contracts e contracts/openapi.yaml (feedback, override e mudança
// de escopo, feature 012).

const pairs: ParityPair[] = [
  ["#/components/schemas/ConflictDocument", contracts.conflictDocumentSchema, "output"],
  ["#/components/schemas/RuleConflict", contracts.ruleConflictSchema, "output"],
  [ok("/rule-conflict-checks", "post"), contracts.ruleConflictCheckSchema, "output"],
  ["#/components/schemas/FeedbackInput", contracts.feedbackInputSchema, "input"],
  [body("/issues/{issueKey}/feedback", "post"), contracts.feedbackInputSchema, "input"],
  ["#/components/schemas/Feedback", contracts.feedbackSchema, "output"],
  [ok("/issues/{issueKey}/feedback", "post", "201"), contracts.feedbackSchema, "output"],
  [ok("/issues/{issueKey}/feedback", "get"), contracts.feedbackListSchema, "output"],
  ["#/components/schemas/Override", contracts.overrideSchema, "output"],
  [body("/feedback/{feedbackId}/overrides", "post"), contracts.overrideRequestInputSchema, "input"],
  [ok("/feedback/{feedbackId}/overrides", "post", "201"), contracts.overrideListSchema, "output"],
  [ok("/overrides", "get"), contracts.overrideListSchema, "output"],
  [body("/overrides/{overrideId}/decision", "post"), contracts.overrideDecisionInputSchema, "input"],
  [ok("/overrides/{overrideId}/decision", "post"), contracts.overrideSchema, "output"],
  ["#/components/schemas/ScopeChange", contracts.scopeChangeSchema, "output"],
  [ok("/scope-changes", "get"), contracts.scopeChangeListSchema, "output"],
  [
    body("/scope-changes/{scopeChangeId}/decision", "post"),
    contracts.scopeChangeDecisionInputSchema,
    "input",
  ],
  [ok("/scope-changes/{scopeChangeId}/decision", "post"), contracts.scopeChangeSchema, "output"],
  ["#/components/schemas/PendingFeedback", contracts.pendingFeedbackSchema, "output"],
  ["#/components/schemas/IssueContext", contracts.issueContextSchema, "output"],
  [
    "#/components/schemas/IssueDetail/properties/feedback",
    contracts.issueDetailSchema.shape.feedback,
    "output",
  ],
];

describe("paridade Zod ↔ OpenAPI (feedback, feature 012)", () => {
  it.each(pairs)("%s", expectParity);

  it("o feedback não pode ser só espaços", () => {
    const repositoryId = "018f4e7a-0000-7000-8000-000000000001";
    const input = contracts.feedbackInputSchema;
    expect(input.safeParse({ repositoryId, body: "usar fila" }).success).toBe(true);
    const blank = input.safeParse({ repositoryId, body: "   \n" });
    expect(blank.success).toBe(false);
    expect(blank.error?.issues[0]?.message).toBe(contracts.FEEDBACK_MESSAGES.empty);
    const empty = input.safeParse({ repositoryId, body: "" });
    expect(empty.error?.issues[0]?.message).toBe(contracts.FEEDBACK_MESSAGES.empty);
    expect(input.safeParse({ body: "usar fila" }).success).toBe(false);
  });

  it("as listas aceitam só os status do contrato", () => {
    expect(contracts.overrideListQuerySchema.safeParse({}).success).toBe(true);
    expect(contracts.overrideListQuerySchema.safeParse({ status: "requested" }).success).toBe(true);
    expect(contracts.overrideListQuerySchema.safeParse({ status: "pending" }).success).toBe(false);
    expect(
      contracts.scopeChangeListQuerySchema.safeParse({ status: "resolved_in_tracker" }).success,
    ).toBe(true);
    expect(contracts.scopeChangeListQuerySchema.safeParse({ status: "denied" }).success).toBe(false);
  });

  it("conflito com regra e com documento", () => {
    const base = { severity: "blocker", explanation: "x" };
    const id = "018f4e7a-0000-7000-8000-000000000001";
    expect(
      contracts.ruleConflictSchema.safeParse({
        ...base,
        source: "rule",
        ruleVersionId: id,
        ruleTitle: "R",
        ruleVersion: 3,
        document: null,
      }).success,
    ).toBe(true);
    expect(
      contracts.ruleConflictSchema.safeParse({
        ...base,
        source: "document",
        ruleVersionId: null,
        ruleTitle: null,
        ruleVersion: null,
        document: { documentId: id, documentVersionId: id, title: "politica-lgpd.pdf", version: 2 },
      }).success,
    ).toBe(true);
  });
});
