CREATE TYPE "public"."pull_request_state" AS ENUM('draft', 'ready_for_review', 'changes_requested', 'approved', 'merged', 'closed');--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"number" integer NOT NULL,
	"url" text NOT NULL,
	"head_branch" text NOT NULL,
	"base_branch" text NOT NULL,
	"state" "pull_request_state" NOT NULL,
	"pending_review_login" text,
	"pending_review_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_requests_issue_key" UNIQUE("tenant_id","issue_id"),
	CONSTRAINT "pull_requests_repository_number_key" UNIQUE("tenant_id","repository_id","number"),
	CONSTRAINT "pull_requests_pending_review_check" CHECK (("pull_requests"."pending_review_login" is null) = ("pull_requests"."pending_review_url" is null))
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "impl_approved_gate_cycle" integer;--> statement-breakpoint
ALTER TABLE "feedbacks" ADD COLUMN "external_review_id" text;--> statement-breakpoint
ALTER TABLE "feedbacks" ADD COLUMN "external_review_url" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feedbacks_review_key" ON "feedbacks" USING btree ("tenant_id","issue_id","external_review_id") WHERE "feedbacks"."external_review_id" is not null;--> statement-breakpoint

-- ── Parte manual: RLS e grants (specs/constitution.md §5) ──
ALTER TABLE "pull_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pull_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "pull_requests"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- O PR da tarefa nunca é apagado: PR fechado é substituído na mesma linha (spec 014, P4).
REVOKE DELETE, TRUNCATE ON "pull_requests" FROM app_user;
