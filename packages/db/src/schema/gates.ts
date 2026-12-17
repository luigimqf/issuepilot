// Execuções dos quality gates (feature 013; ADR-0017). Fonte: contracts/modelo-de-dados.md › GateRun. Somente
// inserção: RLS, REVOKE e o trigger ficam na parte manual de migrations/0021_gates.sql.
import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants } from "./identity.js";
import { issues } from "./issues.js";

export const gateAgentEnum = pgEnum("gate_agent", [
  "test_runner",
  "code_reviewer",
  "security_auditor",
  "acceptance_verifier",
]);
export const gateResultEnum = pgEnum("gate_result", ["passed", "failed", "error"]);

/** Achado de um gate: só referência (`arquivo:linha`, nome do teste), nunca código do cliente. */
export interface GateFindingValue {
  severity: "critical" | "major" | "minor" | "info";
  message: string;
  file?: string | null;
  line?: number | null;
  acceptanceCriterion?: string | null;
  evidence?: string | null;
}

export const gateRuns = pgTable(
  "gate_runs",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    issueId: uuid("issue_id").notNull(),
    specVersion: integer("spec_version").notNull(),
    /** `issues.gate_cycle` na gravação: a contagem de iterações recomeça em cada ciclo. */
    cycle: integer("cycle").notNull(),
    iteration: integer("iteration").notNull(),
    agent: gateAgentEnum("agent").notNull(),
    result: gateResultEnum("result").notNull(),
    blocking: boolean("blocking").notNull(),
    summary: text("summary").notNull(),
    findings: jsonb("findings").$type<GateFindingValue[]>().notNull(),
    /** Commit avaliado: a decisão só junta resultados do mesmo commit. */
    commitSha: text("commit_sha").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    /**
     * Ordem de gravação. `clock_timestamp()`, não `now()`: a transação que espera a trava da tarefa começou
     * antes da que gravou, e a hora do começo inverteria a ordem.
     */
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    // Também serve à leitura por tarefa, ciclo e iteração.
    unique("gate_runs_round_key").on(
      t.tenantId,
      t.issueId,
      t.cycle,
      t.iteration,
      t.agent,
      t.commitSha,
    ),
    foreignKey({
      name: "gate_runs_issue_fk",
      columns: [t.tenantId, t.issueId],
      foreignColumns: [issues.tenantId, issues.id],
    }),
  ],
);
