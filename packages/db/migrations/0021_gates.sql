CREATE TYPE "public"."gate_agent" AS ENUM('test_runner', 'code_reviewer', 'security_auditor', 'acceptance_verifier');--> statement-breakpoint
CREATE TYPE "public"."gate_result" AS ENUM('passed', 'failed', 'error');--> statement-breakpoint
CREATE TABLE "gate_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"spec_version" integer NOT NULL,
	"cycle" integer NOT NULL,
	"iteration" integer NOT NULL,
	"agent" "gate_agent" NOT NULL,
	"result" "gate_result" NOT NULL,
	"blocking" boolean NOT NULL,
	"summary" text NOT NULL,
	"findings" jsonb NOT NULL,
	"commit_sha" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "gate_runs_round_key" UNIQUE("tenant_id","issue_id","cycle","iteration","agent","commit_sha")
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "gate_cycle" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD COLUMN "reverted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD COLUMN "reverted_commit_sha" text;--> statement-breakpoint
ALTER TABLE "gate_runs" ADD CONSTRAINT "gate_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_runs" ADD CONSTRAINT "gate_runs_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD CONSTRAINT "plan_tasks_reverted_check" CHECK (("plan_tasks"."reverted_at" is null) = ("plan_tasks"."reverted_commit_sha" is null) and ("plan_tasks"."reverted_at" is null or ("plan_tasks"."status" = 'invalidated' and "plan_tasks"."completed_at" is not null)));--> statement-breakpoint

-- ── Parte manual: RLS e somente inserção (specs/constitution.md §5) ──
ALTER TABLE "gate_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "gate_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "gate_runs"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- O resultado de um gate nunca muda: sem UPDATE/DELETE para o app_user e trigger que rejeita a mudança também
-- para o dono da tabela (a função é da 0007_rules).
REVOKE UPDATE, DELETE, TRUNCATE ON "gate_runs" FROM app_user;--> statement-breakpoint
CREATE TRIGGER gate_runs_append_only
  BEFORE UPDATE OR DELETE ON "gate_runs"
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint
CREATE TRIGGER gate_runs_append_only_truncate
  BEFORE TRUNCATE ON "gate_runs"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();
