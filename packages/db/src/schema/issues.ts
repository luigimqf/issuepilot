// Tarefas da pipeline (feature 009; a importação do issue tracker chega na 010).
// Fonte: contracts/modelo-de-dados.md › Issue. `state` só muda pela máquina de estados de packages/domain,
// na mesma transação do DomainEvent (`issuesRepo.applyTransition`).
// RLS, grants, a FK de ai_usage_records e as funções SECURITY DEFINER ficam na parte manual de
// migrations/0014_issues.sql.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { issueStateEnum } from "./events.js";
import { projects, tenants, users } from "./identity.js";
import { integrationProviderEnum } from "./integrations.js";
import { issueTypeEnum } from "./issue-templates.js";

export const issues = pgTable(
  "issues",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: uuid("project_id").notNull(),
    externalProvider: integrationProviderEnum("external_provider").notNull(),
    externalId: text("external_id").notNull(),
    /** Chave no tracker (ex. `PAG-42`), a mesma de `--id`. */
    externalKey: text("external_key").notNull(),
    externalUrl: text("external_url").notNull(),
    title: text("title").notNull(),
    issueType: issueTypeEnum("issue_type").notNull(),
    priority: text("priority"),
    assigneeUserId: uuid("assignee_user_id"),
    /**
     * Conta do responsável no tracker, na última leitura (feature 016): distingue "o responsável ficou sem
     * vínculo" (continua) de "a tarefa mudou de responsável". Nunca sai pela API.
     */
    externalAssigneeId: text("external_assignee_id"),
    state: issueStateEnum("state").notNull(),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).notNull(),
    dorMissingFields: text("dor_missing_fields")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Resultado da última validação da DoR (feature 010); nulo em tarefa gravada antes dela. */
    dorResult: text("dor_result").$type<"passed" | "missing_fields" | "no_template">(),
    /** Estado antes de `spec_generating` (timeout de 2 h). */
    previousState: issueStateEnum("previous_state"),
    /**
     * Última edição do conteúdo no tracker (o `updated` lido na entrada), gravada só quando
     * `externalContentSha256` muda: status, labels, responsável e comentários também mudam o `updated` do Jira.
     */
    externalUpdatedAt: timestamp("external_updated_at", { withTimezone: true }),
    /** SHA-256 do título, da descrição, do tipo e da prioridade lidos do tracker; nulo antes da correção da 011. */
    externalContentSha256: text("external_content_sha256"),
    branchName: text("branch_name"),
    /** Última iteração de gates aberta no ciclo; sobe em `implementing → quality_check`. */
    gateIteration: integer("gate_iteration").notNull().default(0),
    /** Sobe a cada zeragem de `gate_iteration` (feature 013): separa as execuções de cada contagem. */
    gateCycle: integer("gate_cycle").notNull().default(0),
    /**
     * Ciclo de gates em que o checkpoint 2 foi aprovado (feature 014): a aprovação vale enquanto for igual a
     * `gateCycle`.
     */
    implApprovedGateCycle: integer("impl_approved_gate_cycle"),
    /** `synced` / `pending` / `failed`. */
    externalSyncStatus: text("external_sync_status").notNull().default("pending"),
    /** Código da última falha de sincronização; nulo em `synced` e `pending`. */
    externalSyncError: text("external_sync_error"),
    /**
     * Quando a sincronização foi pedida pela última vez (transição, divergência, mapeamento salvo). É o que a
     * varredura `issues_pending_sync` compara: `updated_at` também muda com as edições vindas do tracker.
     */
    externalSyncRequestedAt: timestamp("external_sync_requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("issues_tenant_id_id_key").on(t.tenantId, t.id),
    unique("issues_tenant_id_external_provider_external_id_key").on(
      t.tenantId,
      t.externalProvider,
      t.externalId,
    ),
    unique("issues_tenant_id_external_key_key").on(t.tenantId, t.externalKey),
    index("issues_tenant_id_assignee_user_id_state_idx").on(t.tenantId, t.assigneeUserId, t.state),
    index("issues_state_state_changed_at_idx").on(t.state, t.stateChangedAt),
    index("issues_failed_sync_idx")
      .on(t.tenantId, t.projectId)
      .where(sql`${t.externalSyncStatus} = 'failed'`),
    foreignKey({
      name: "issues_project_fk",
      columns: [t.tenantId, t.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }),
    foreignKey({
      name: "issues_assignee_fk",
      columns: [t.tenantId, t.assigneeUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      "issues_external_sync_status_check",
      sql`${t.externalSyncStatus} in ('synced', 'pending', 'failed')`,
    ),
    check(
      "issues_dor_result_check",
      sql`${t.dorResult} is null or ${t.dorResult} in ('passed', 'missing_fields', 'no_template')`,
    ),
  ],
);
