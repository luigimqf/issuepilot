// Perfil da empresa e perfil do projeto (feature 004). Fonte: contracts/modelo-de-dados.md › CompanyProfile e
// ProjectProfile. As linhas nascem no primeiro PUT (não há seed).
// RLS e policies ficam na parte manual de migrations/0005_profiles_templates.sql.
import { sql } from "drizzle-orm";
import { foreignKey, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { projects, tenants } from "./identity.js";
import { repositories } from "./projects.js";

export interface GlossaryEntryJson {
  term: string;
  definition: string;
}

export interface DefinitionCriterionJson {
  criterion: string;
}

export const companyProfiles = pgTable(
  "company_profiles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    companyDescription: text("company_description"),
    domainGlossary: jsonb("domain_glossary")
      .$type<GlossaryEntryJson[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Critérios adicionais aos campos obrigatórios dos templates. */
    definitionOfReady: jsonb("definition_of_ready")
      .$type<DefinitionCriterionJson[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    definitionOfDone: jsonb("definition_of_done")
      .$type<DefinitionCriterionJson[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Padrão de título/descrição de PR. */
    prStandard: text("pr_standard"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("company_profiles_tenant_id_key").on(t.tenantId)],
);

export const projectProfiles = pgTable(
  "project_profiles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: uuid("project_id").notNull(),
    stack: text("stack"),
    testCommand: text("test_command"),
    lintCommand: text("lint_command"),
    typecheckCommand: text("typecheck_command"),
    buildCommand: text("build_command"),
    branchConvention: text("branch_convention"),
    commitConvention: text("commit_convention"),
    prConvention: text("pr_convention"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("project_profiles_tenant_id_project_id_key").on(t.tenantId, t.projectId),
    foreignKey({
      name: "project_profiles_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
  ],
);

/**
 * Perfil técnico próprio de um repositório (adendo de 2026-12-06): sobrepõe, por inteiro, a stack e os comandos
 * do perfil do projeto. RLS na parte manual de migrations/0006_repository_profiles.sql.
 */
export const repositoryProfiles = pgTable(
  "repository_profiles",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    repositoryId: uuid("repository_id").notNull(),
    stack: text("stack"),
    testCommand: text("test_command"),
    lintCommand: text("lint_command"),
    typecheckCommand: text("typecheck_command"),
    buildCommand: text("build_command"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("repository_profiles_tenant_id_repository_id_key").on(t.tenantId, t.repositoryId),
    // Desvincular o repositório (exclusão física) apaga o perfil próprio.
    foreignKey({
      name: "repository_profiles_repository_fk",
      columns: [t.tenantId, t.repositoryId],
      foreignColumns: [repositories.tenantId, repositories.id],
    }).onDelete("cascade"),
  ],
);
