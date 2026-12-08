// Regras e versões (feature 005). Fonte: contracts/modelo-de-dados.md › Rule e RuleVersion.
// `rules` guarda o estado atual; `rule_versions` os retratos imutáveis (somente inserção).
// RLS, policies, grants e triggers ficam na parte manual de migrations/0007_rules.sql.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants, users } from "./identity.js";

export const scopeTypeEnum = pgEnum("scope_type", ["tenant", "project", "repository"]);
export const ruleStatusEnum = pgEnum("rule_status", [
  "suggested",
  "active",
  "rejected",
  "archived",
]);
export const ruleSeverityEnum = pgEnum("rule_severity", ["blocker", "warning", "info"]);
export const ruleCategoryEnum = pgEnum("rule_category", [
  "compliance",
  "security",
  "architecture",
  "code",
  "business",
]);

export const rules = pgTable(
  "rules",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    scopeType: scopeTypeEnum("scope_type").notNull(),
    /**
     * `projects.id` ou `repositories.id`; nulo no escopo `tenant`. Sem FK: o repositório é apagado no
     * desvínculo e a regra (arquivada) fica. O service confere a existência dentro de `withTenant`.
     */
    scopeId: uuid("scope_id"),
    status: ruleStatusEnum("status").notNull(),
    /** Começa em 1; sobe no `UPDATE` que precede a inserção da versão. */
    currentVersion: integer("current_version").notNull().default(1),
    /** Última versão conferida pelo job de consistência regra × regra. */
    consistencyCheckedVersion: integer("consistency_checked_version"),
    /**
     * Tentativas da versão atual com resposta do modelo inutilizável (recusa, corte, formato). No teto, a
     * varredura diária para de reenfileirar; volta a 0 com versão nova, aprovação ou checagem concluída.
     */
    consistencyFailures: integer("consistency_failures").notNull().default(0),
    /**
     * Quando sugerida pela IA: versão do documento de origem. A FK composta para
     * `knowledge_document_versions` é criada como `NOT VALID` na parte manual da 0009_knowledge (o schema de
     * regras não importa o de conhecimento, que já importa este).
     */
    sourceDocumentVersionId: uuid("source_document_version_id"),
    approvedBy: uuid("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("rules_tenant_id_id_key").on(t.tenantId, t.id),
    foreignKey({
      name: "rules_approved_by_fk",
      columns: [t.tenantId, t.approvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check("rules_scope_check", sql`(${t.scopeType} = 'tenant') = (${t.scopeId} is null)`),
    index("rules_tenant_id_status_idx").on(t.tenantId, t.status),
    index("rules_tenant_id_scope_idx").on(t.tenantId, t.scopeType, t.scopeId),
  ],
);

export const ruleVersions = pgTable(
  "rule_versions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    ruleId: uuid("rule_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    category: ruleCategoryEnum("category").notNull(),
    severity: ruleSeverityEnum("severity").notNull(),
    /** Nulo se sugerida pela IA ou gravada pelo sistema (seed). */
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("rule_versions_tenant_id_id_key").on(t.tenantId, t.id),
    unique("rule_versions_rule_version_key").on(t.tenantId, t.ruleId, t.version),
    foreignKey({
      name: "rule_versions_rule_fk",
      columns: [t.tenantId, t.ruleId],
      foreignColumns: [rules.tenantId, rules.id],
    }),
    foreignKey({
      name: "rule_versions_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
