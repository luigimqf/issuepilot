// Paridade Zod ↔ OpenAPI da auditoria (feature 015) e a leitura da query de GET /audit-events.
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { expectParity, ok, type ParityPair } from "./parity.js";

const pairs: ParityPair[] = [
  ["#/components/schemas/AuditEventType", contracts.auditEventTypeSchema, "output"],
  ["#/components/schemas/AuditPerson", contracts.auditPersonSchema, "output"],
  ["#/components/schemas/AuditActor", contracts.auditActorSchema, "output"],
  ["#/components/schemas/AuditCitedRule", contracts.auditCitedRuleSchema, "output"],
  ["#/components/schemas/AuditFeedback", contracts.auditFeedbackSchema, "output"],
  ["#/components/schemas/AuditOverride", contracts.auditOverrideSchema, "output"],
  ["#/components/schemas/AuditScopeChange", contracts.auditScopeChangeSchema, "output"],
  ["#/components/schemas/DomainEvent", contracts.domainEventSchema, "output"],
  ["#/components/schemas/AuditEventDetail", contracts.auditEventDetailSchema, "output"],
  [ok("/audit-events", "get"), contracts.auditEventListSchema, "output"],
  [ok("/audit-events/{eventId}", "get"), contracts.auditEventDetailSchema, "output"],
  [ok("/audit-events/actors", "get"), contracts.auditActorListSchema, "output"],
];

describe("paridade Zod ↔ OpenAPI (feature 015)", () => {
  it.each(pairs)("%s", expectParity);
});

describe("query de GET /audit-events", () => {
  const parse = (query: Record<string, string>) => contracts.auditEventListQuerySchema.safeParse(query);
  const PROJECT = "018f4e7a-0000-7000-8000-000000000001";

  it("sem filtro usa a página 1 com 20 itens e não fixa a ordem", () => {
    const parsed = contracts.auditEventListQuerySchema.parse({});
    expect(parsed).toEqual({ page: 1, pageSize: 20 });
  });

  it("aceita todos os filtros do contrato", () => {
    const parsed = contracts.auditEventListQuerySchema.parse({
      issueKey: "PAG-42",
      projectId: PROJECT,
      actorId: "acceptance-verifier",
      eventType: "override.decided",
      from: "2026-11-20T03:00:00.000Z",
      to: "2026-12-21T03:00:00.000Z",
      order: "asc",
      page: "2",
      pageSize: "50",
    });
    expect(parsed.page).toBe(2);
    expect(parsed.order).toBe("asc");
    expect(parsed.eventType).toBe("override.decided");
  });

  it("recusa tipo fora do catálogo, ordem desconhecida, projeto que não é uuid e data inválida", () => {
    expect(parse({ eventType: "issue.deleted" }).success).toBe(false);
    expect(parse({ order: "newest" }).success).toBe(false);
    expect(parse({ projectId: "pagamentos" }).success).toBe(false);
    expect(parse({ from: "ontem" }).success).toBe(false);
    expect(parse({ issueKey: "" }).success).toBe(false);
  });

  it("recusa o período invertido, com a mensagem no campo `to`", () => {
    const result = parse({ from: "2026-12-20T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["to"]);
    expect(result.error?.issues[0]?.message).toBe(contracts.AUDIT_MESSAGES.invalidPeriod);
  });

  it("o id do evento é um inteiro positivo em texto", () => {
    expect(contracts.auditEventIdSchema.safeParse("42").success).toBe(true);
    for (const value of ["0", "-1", "4.2", "abc", ""])
      expect(contracts.auditEventIdSchema.safeParse(value).success, value).toBe(false);
  });
});
