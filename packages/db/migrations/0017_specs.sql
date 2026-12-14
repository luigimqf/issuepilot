CREATE TYPE "public"."plan_task_status" AS ENUM('pending', 'done', 'invalidated');--> statement-breakpoint
CREATE TABLE "plan_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"spec_id" uuid NOT NULL,
	"code" text NOT NULL,
	"description" text NOT NULL,
	"covers_acceptance_criteria" text[] DEFAULT '{}'::text[] NOT NULL,
	"expected_tests" text,
	"status" "plan_task_status" NOT NULL,
	"introduced_in_version" integer NOT NULL,
	"invalidated_in_version" integer,
	"completed_at" timestamp with time zone,
	"completed_commit_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_tasks_tenant_id_spec_id_code_key" UNIQUE("tenant_id","spec_id","code")
);
--> statement-breakpoint
CREATE TABLE "spec_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"spec_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"repository_id" uuid NOT NULL,
	"content_md" text NOT NULL,
	"plan_json" jsonb NOT NULL,
	"content_sha256" text NOT NULL,
	"acceptance_criteria" jsonb NOT NULL,
	"sources" jsonb NOT NULL,
	"created_from_feedback_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spec_versions_tenant_id_spec_id_version_key" UNIQUE("tenant_id","spec_id","version")
);
--> statement-breakpoint
CREATE TABLE "specs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"current_version" integer NOT NULL,
	"approved_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "specs_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "specs_tenant_id_issue_id_key" UNIQUE("tenant_id","issue_id")
);
--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD CONSTRAINT "plan_tasks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD CONSTRAINT "plan_tasks_spec_fk" FOREIGN KEY ("tenant_id","spec_id") REFERENCES "public"."specs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_spec_fk" FOREIGN KEY ("tenant_id","spec_id") REFERENCES "public"."specs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "specs" ADD CONSTRAINT "specs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "specs" ADD CONSTRAINT "specs_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- Parte manual (o drizzle-kit não gera): RLS, grants e o trigger de somente inserção.
ALTER TABLE "specs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "specs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "specs"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "spec_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "spec_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "spec_versions"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "plan_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plan_tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "plan_tasks"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- A spec e as tarefas do plano nunca são apagadas (tarefa invalidada continua na spec).
REVOKE DELETE, TRUNCATE ON "specs" FROM app_user;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "plan_tasks" FROM app_user;--> statement-breakpoint

-- spec_versions é somente inserção, como rule_versions: sem UPDATE/DELETE para o app_user e trigger que
-- rejeita a mudança também para o dono da tabela (a função é da 0007_rules).
REVOKE UPDATE, DELETE, TRUNCATE ON "spec_versions" FROM app_user;--> statement-breakpoint
CREATE TRIGGER spec_versions_append_only
  BEFORE UPDATE OR DELETE ON "spec_versions"
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint
CREATE TRIGGER spec_versions_append_only_truncate
  BEFORE TRUNCATE ON "spec_versions"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();
