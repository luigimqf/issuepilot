CREATE TYPE "public"."checkpoint" AS ENUM('plan', 'implementation', 'pull_request');--> statement-breakpoint
CREATE TYPE "public"."feedback_outcome" AS ENUM('accepted', 'rejected_conflict', 'scope_change', 'overridden');--> statement-breakpoint
CREATE TYPE "public"."feedback_source" AS ENUM('developer', 'reviewer');--> statement-breakpoint
CREATE TYPE "public"."override_status" AS ENUM('requested', 'approved', 'denied');--> statement-breakpoint
CREATE TYPE "public"."scope_change_status" AS ENUM('pending', 'approved', 'rejected', 'resolved_in_tracker');--> statement-breakpoint
CREATE TABLE "feedbacks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"checkpoint" "checkpoint" NOT NULL,
	"source" "feedback_source" NOT NULL,
	"author_user_id" uuid,
	"reviewer_login" text,
	"body" text NOT NULL,
	"outcome" "feedback_outcome" NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scope_verdict" jsonb,
	"warning_justification" text,
	"resulting_spec_version" integer,
	"external_comment_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedbacks_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"feedback_id" uuid NOT NULL,
	"rule_version_id" uuid,
	"document_version_id" uuid,
	"explanation" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"justification" text NOT NULL,
	"status" "override_status" NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overrides_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "overrides_feedback_rule_key" UNIQUE("tenant_id","feedback_id","rule_version_id"),
	CONSTRAINT "overrides_feedback_document_key" UNIQUE("tenant_id","feedback_id","document_version_id"),
	CONSTRAINT "overrides_target_check" CHECK (("overrides"."rule_version_id" is null) <> ("overrides"."document_version_id" is null))
);
--> statement-breakpoint
CREATE TABLE "scope_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"feedback_id" uuid NOT NULL,
	"affected_acceptance_criteria" text[] DEFAULT '{}'::text[] NOT NULL,
	"explanation" text NOT NULL,
	"return_state" "issue_state" NOT NULL,
	"status" "scope_change_status" NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scope_changes_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "scope_changes_feedback_key" UNIQUE("tenant_id","feedback_id")
);
--> statement-breakpoint
ALTER TABLE "feedbacks" ADD CONSTRAINT "feedbacks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedbacks" ADD CONSTRAINT "feedbacks_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedbacks" ADD CONSTRAINT "feedbacks_author_fk" FOREIGN KEY ("tenant_id","author_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_feedback_fk" FOREIGN KEY ("tenant_id","feedback_id") REFERENCES "public"."feedbacks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_rule_version_fk" FOREIGN KEY ("tenant_id","rule_version_id") REFERENCES "public"."rule_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_document_version_fk" FOREIGN KEY ("tenant_id","document_version_id") REFERENCES "public"."knowledge_document_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_requested_by_fk" FOREIGN KEY ("tenant_id","requested_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_changes" ADD CONSTRAINT "scope_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_changes" ADD CONSTRAINT "scope_changes_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_changes" ADD CONSTRAINT "scope_changes_feedback_fk" FOREIGN KEY ("tenant_id","feedback_id") REFERENCES "public"."feedbacks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_changes" ADD CONSTRAINT "scope_changes_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedbacks_issue_idx" ON "feedbacks" USING btree ("tenant_id","issue_id","created_at");--> statement-breakpoint
CREATE INDEX "overrides_status_idx" ON "overrides" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "scope_changes_pending_issue_key" ON "scope_changes" USING btree ("tenant_id","issue_id") WHERE "scope_changes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "scope_changes_status_idx" ON "scope_changes" USING btree ("tenant_id","status");--> statement-breakpoint

-- Parte manual (o drizzle-kit não gera): RLS, grants e a ligação de spec_versions com o feedback.
ALTER TABLE "feedbacks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feedbacks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "feedbacks"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "overrides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "overrides" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "overrides"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scope_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scope_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "scope_changes"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- Feedback, override e mudança de escopo nunca são apagados (histórico de auditoria).
REVOKE DELETE, TRUNCATE ON "feedbacks" FROM app_user;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "overrides" FROM app_user;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "scope_changes" FROM app_user;--> statement-breakpoint

-- spec_versions.created_from_feedback_id (coluna da 0017_specs) ganha a FK composta com o tenant, e um
-- feedback gera no máximo uma versão.
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_feedback_fk"
  FOREIGN KEY ("tenant_id", "created_from_feedback_id") REFERENCES "feedbacks"("tenant_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "spec_versions_feedback_key" ON "spec_versions" ("tenant_id", "created_from_feedback_id")
  WHERE "created_from_feedback_id" IS NOT NULL;
