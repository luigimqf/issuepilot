// Templates de tarefa (feature 004). Fonte: contracts/modelo-de-dados.md › IssueTemplate.
// Um template por tipo e escopo: padrão do tenant (project_id nulo) ou sobreposição de um projeto.
// RLS e policies ficam na parte manual de migrations/0005_profiles_templates.sql.
import { sql } from "drizzle-orm";
import {
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects, tenants, users } from "./identity.js";

export const issueTypeEnum = pgEnum("issue_type", ["feature", "bug", "chore", "spike"]);

export interface IssueTemplateFieldJson {
  key: string;
  label: string;
  required: boolean;
  help: string | null;
  example: string | null;
}

export const issueTemplates = pgTable(
  "issue_templates",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    /** Nulo = padrão do tenant; projeto sobrepõe. */
    projectId: uuid("project_id"),
    issueType: issueTypeEnum("issue_type").notNull(),
    fields: jsonb("fields").$type<IssueTemplateFieldJson[]>().notNull(),
    /** Começa em 1; sobe quando os campos mudam. */
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "issue_templates_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
    foreignKey({
      name: "issue_templates_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex("issue_templates_scope_type_key").on(
      t.tenantId,
      sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.issueType,
    ),
  ],
);
