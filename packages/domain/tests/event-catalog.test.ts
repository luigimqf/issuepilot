import { describe, expect, it } from "vitest";
import {
  DOMAIN_EVENT_TYPES,
  HISTORICAL_EVENT_TYPES,
  isDomainEventType,
  PROJECT_PAYLOAD_EVENT_TYPES,
  RULE_EVENT_TYPES,
  TENANT_ONLY_EVENT_TYPES,
  type CliTokenEventType,
  type DomainEventType,
  type IdentityEventType,
  type IntegrationEventType,
  type IssueTemplateEventType,
  type KnowledgeEventType,
  type ProfileEventType,
  type ProjectEventType,
  type RepositoryProfileEventType,
  type RuleEventType,
  type WorkflowEventType,
} from "../src/index.js";

// As uniões de cada feature cabem no catálogo: se uma ganhar um tipo que o catálogo não tem, este arquivo
// deixa de compilar.
type FeatureEventType =
  | IdentityEventType
  | IntegrationEventType
  | ProjectEventType
  | ProfileEventType
  | RepositoryProfileEventType
  | IssueTemplateEventType
  | RuleEventType
  | KnowledgeEventType
  | CliTokenEventType
  | WorkflowEventType;
const featureTypeIsInCatalog = (type: FeatureEventType): DomainEventType => type;
const written = DOMAIN_EVENT_TYPES.filter((type) => !HISTORICAL_EVENT_TYPES.includes(type));

describe("catálogo dos tipos de evento", () => {
  it("não repete tipo e segue o formato área.ação", () => {
    expect(new Set(DOMAIN_EVENT_TYPES).size).toBe(DOMAIN_EVENT_TYPES.length);
    for (const type of DOMAIN_EVENT_TYPES) expect(type).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });

  it("tem os 68 tipos aprovados na spec 015 (67 gravados e 1 histórico)", () => {
    expect(DOMAIN_EVENT_TYPES).toHaveLength(68);
    expect(written).toHaveLength(67);
    expect(featureTypeIsInCatalog("gate.recorded")).toBe("gate.recorded");
    expect(HISTORICAL_EVENT_TYPES).toEqual(["user.issue_tracker_account_updated"]);
  });

  it("traz os tipos que as features 011 a 014 gravavam fora das uniões", () => {
    for (const type of [
      "spec.version_created",
      "checkpoint.approved",
      "feedback.submitted",
      "override.requested",
      "override.decided",
      "scope_change.decided",
      "pull_request.opened",
      "pull_request.reused",
      "pull_request.ready_for_review",
      "pull_request.review_submitted",
      "pull_request.merged",
      "pull_request.closed",
      "pull_request.reopened",
    ])
      expect(isDomainEventType(type), type).toBe(true);
    expect(isDomainEventType("issue.deleted")).toBe(false);
  });

  it("os grupos usados pelo escopo da auditoria são do catálogo", () => {
    expect(PROJECT_PAYLOAD_EVENT_TYPES).toHaveLength(7);
    expect(RULE_EVENT_TYPES).toHaveLength(4);
    expect(TENANT_ONLY_EVENT_TYPES).toEqual(["role.assigned", "role.unassigned"]);
    for (const type of [
      ...PROJECT_PAYLOAD_EVENT_TYPES,
      ...RULE_EVENT_TYPES,
      ...TENANT_ONLY_EVENT_TYPES,
    ])
      expect(isDomainEventType(type), type).toBe(true);
  });
});
