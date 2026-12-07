CREATE TYPE "public"."rule_category" AS ENUM('compliance', 'security', 'architecture', 'code', 'business');--> statement-breakpoint
CREATE TYPE "public"."rule_severity" AS ENUM('blocker', 'warning', 'info');--> statement-breakpoint
CREATE TYPE "public"."rule_status" AS ENUM('suggested', 'active', 'rejected', 'archived');--> statement-breakpoint
CREATE TYPE "public"."scope_type" AS ENUM('tenant', 'project', 'repository');--> statement-breakpoint
CREATE TYPE "public"."ai_operation" AS ENUM('rule_conflict_check', 'rule_suggestion', 'consistency_check', 'embedding');--> statement-breakpoint
CREATE TYPE "public"."consistency_kind" AS ENUM('rule_rule', 'claude_md_rule');--> statement-breakpoint
CREATE TABLE "rule_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"category" "rule_category" NOT NULL,
	"severity" "rule_severity" NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_versions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "rule_versions_rule_version_key" UNIQUE("tenant_id","rule_id","version")
);
--> statement-breakpoint
CREATE TABLE "rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"scope_type" "scope_type" NOT NULL,
	"scope_id" uuid,
	"status" "rule_status" NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"consistency_checked_version" integer,
	"source_document_version_id" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rules_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "rules_scope_check" CHECK (("rules"."scope_type" = 'tenant') = ("rules"."scope_id" is null))
);
--> statement-breakpoint
CREATE TABLE "ai_usage_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid,
	"operation" "ai_operation" NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consistency_findings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "consistency_kind" NOT NULL,
	"repository_id" uuid,
	"claude_md_commit_sha" text,
	"rule_version_ids" uuid[] NOT NULL,
	"explanation" text NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_rule_fk" FOREIGN KEY ("tenant_id","rule_id") REFERENCES "public"."rules"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rules" ADD CONSTRAINT "rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rules" ADD CONSTRAINT "rules_approved_by_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consistency_findings" ADD CONSTRAINT "consistency_findings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rules_tenant_id_status_idx" ON "rules" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "rules_tenant_id_scope_idx" ON "rules" USING btree ("tenant_id","scope_type","scope_id");--> statement-breakpoint
CREATE INDEX "ai_usage_records_tenant_id_created_at_idx" ON "ai_usage_records" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_records_tenant_id_issue_id_idx" ON "ai_usage_records" USING btree ("tenant_id","issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "consistency_findings_open_key" ON "consistency_findings" USING btree ("tenant_id","kind","rule_version_ids") WHERE "consistency_findings"."resolved_at" is null;--> statement-breakpoint

-- ───── Parte manual (RLS, policies, somente inserção e lookup sem tenant) ─────

-- RLS forçado com o padrão nullif (AGENTS.md): '' depois de uma transação com set_config local.
ALTER TABLE "rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "rules"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "rule_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rule_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "rule_versions"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "consistency_findings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "consistency_findings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "consistency_findings"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "ai_usage_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "ai_usage_records"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- rule_versions e ai_usage_records são somente inserção: sem UPDATE/DELETE para o app_user e trigger que
-- recusa até o dono (como domain_events).
REVOKE UPDATE, DELETE, TRUNCATE ON rule_versions FROM app_user;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON ai_usage_records FROM app_user;--> statement-breakpoint
CREATE FUNCTION reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% é append-only: % não é permitido', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;--> statement-breakpoint
CREATE TRIGGER rule_versions_append_only
  BEFORE UPDATE OR DELETE ON rule_versions
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint
CREATE TRIGGER rule_versions_append_only_truncate
  BEFORE TRUNCATE ON rule_versions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint
CREATE TRIGGER ai_usage_records_append_only
  BEFORE UPDATE OR DELETE ON ai_usage_records
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint
CREATE TRIGGER ai_usage_records_append_only_truncate
  BEFORE TRUNCATE ON ai_usage_records
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();--> statement-breakpoint

-- Job diário de consistência (worker): antes de conhecer o tenant, só a lista de tenants com regra ativa
-- cuja versão atual ainda não foi conferida. FORCE RLS vale para o dono: a função definer precisa de policy.
CREATE POLICY security_definer_lookup ON rules FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE FUNCTION tenants_with_pending_rule_consistency()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT r.tenant_id FROM rules r
  WHERE r.status = 'active'
    AND (r.consistency_checked_version IS NULL OR r.consistency_checked_version < r.current_version)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenants_with_pending_rule_consistency() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenants_with_pending_rule_consistency() TO app_user;
