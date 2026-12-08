// Linhas do banco → corpo do contrato (Rule, RuleVersion).
import type { Rule, RuleVersion } from "@issue-pilot/contracts";
import type { OpenRuleFinding, RuleVersionView, RuleView } from "@issue-pilot/db";

export function toRule(row: RuleView, findings: readonly OpenRuleFinding[] = []): Rule {
  return {
    id: row.id,
    status: row.status,
    scopeType: row.scopeType,
    scopeId: row.scopeId,
    scopeName: row.scopeName,
    currentVersion: row.currentVersion,
    currentVersionId: row.currentVersionId,
    title: row.title,
    description: row.description,
    category: row.category,
    severity: row.severity,
    sourceDocumentVersionId: row.sourceDocumentVersionId,
    sourceDocument: row.sourceDocument,
    approvedBy: row.approvedBy,
    approvedByName: row.approvedByName,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    conflicts: findings.map((finding) => ({
      findingId: finding.findingId,
      ruleId: finding.otherRuleId,
      ruleTitle: finding.otherRuleTitle,
      ruleVersion: finding.otherRuleVersion,
      explanation: finding.explanation,
      createdAt: finding.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toRuleVersion(row: RuleVersionView): RuleVersion {
  return {
    id: row.id,
    ruleId: row.ruleId,
    version: row.version,
    title: row.title,
    description: row.description,
    category: row.category,
    severity: row.severity,
    createdBy: row.createdBy,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
  };
}
