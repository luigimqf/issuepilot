CREATE TABLE "issues" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"external_provider" "integration_provider" NOT NULL,
	"external_id" text NOT NULL,
	"external_key" text NOT NULL,
	"external_url" text NOT NULL,
	"title" text NOT NULL,
	"issue_type" "issue_type" NOT NULL,
	"priority" text,
	"assignee_user_id" uuid,
	"state" "issue_state" NOT NULL,
	"state_changed_at" timestamp with time zone NOT NULL,
	"dor_missing_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"previous_state" "issue_state",
	"external_updated_at" timestamp with time zone,
	"branch_name" text,
	"gate_iteration" integer DEFAULT 0 NOT NULL,
	"external_sync_status" text DEFAULT 'pending' NOT NULL,
	"external_sync_error" text,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issues_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "issues_tenant_id_external_provider_external_id_key" UNIQUE("tenant_id","external_provider","external_id"),
	CONSTRAINT "issues_tenant_id_external_key_key" UNIQUE("tenant_id","external_key"),
	CONSTRAINT "issues_external_sync_status_check" CHECK ("issues"."external_sync_status" in ('synced', 'pending', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_assignee_fk" FOREIGN KEY ("tenant_id","assignee_user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_tenant_id_assignee_user_id_state_idx" ON "issues" USING btree ("tenant_id","assignee_user_id","state");--> statement-breakpoint
CREATE INDEX "issues_state_state_changed_at_idx" ON "issues" USING btree ("state","state_changed_at");--> statement-breakpoint
CREATE INDEX "issues_failed_sync_idx" ON "issues" USING btree ("tenant_id","project_id") WHERE "issues"."external_sync_status" = 'failed';--> statement-breakpoint

-- Parte manual (o drizzle-kit não gera): RLS, grants, a FK de ai_usage_records e as funções SECURITY DEFINER.
ALTER TABLE "issues" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "issues" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "issues"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- Tarefa nunca é apagada (histórico de auditoria).
REVOKE DELETE, TRUNCATE ON "issues" FROM app_user;--> statement-breakpoint

-- Consumo de IA por tarefa: a FK esperava a tabela (feature 005). Todas as linhas existentes têm issue_id nulo.
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_issue_fk"
  FOREIGN KEY ("tenant_id", "issue_id") REFERENCES "issues"("tenant_id", "id");--> statement-breakpoint

-- Jobs do worker que olham todos os tenants: só devolvem ids. FORCE RLS vale para o dono: a função definer
-- precisa de policy.
CREATE POLICY security_definer_lookup ON "issues" FOR SELECT TO migrator USING (true);--> statement-breakpoint

-- Timeout de spec_generating (2 h): tarefas nesse estado desde antes de `before`.
CREATE FUNCTION issues_spec_generating_timed_out(before timestamptz)
RETURNS TABLE (tenant_id uuid, issue_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM issues i
  WHERE i.state = 'spec_generating' AND i.state_changed_at < before
  ORDER BY i.state_changed_at
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION issues_spec_generating_timed_out(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION issues_spec_generating_timed_out(timestamptz) TO app_user;--> statement-breakpoint

-- Varredura das sincronizações: tarefas `pending` sem mudança desde antes de `before` (o job não entrou na fila).
CREATE FUNCTION issues_pending_sync(before timestamptz)
RETURNS TABLE (tenant_id uuid, issue_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM issues i
  WHERE i.external_sync_status = 'pending' AND i.updated_at < before
  ORDER BY i.updated_at
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION issues_pending_sync(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION issues_pending_sync(timestamptz) TO app_user;--> statement-breakpoint

-- Webhook do Jira (ADR-0008): a rota traz o id da integração, e o tenant só é conhecido depois deste lookup.
-- A policy security_definer_lookup de integrations é da 0002_integrations.
CREATE FUNCTION jira_integration_by_id(p_integration_id uuid)
RETURNS TABLE (tenant_id uuid, integration_id uuid, external_account_id text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id, i.external_account_id, i.status::text
  FROM integrations i WHERE i.id = p_integration_id AND i.provider = 'jira'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION jira_integration_by_id(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION jira_integration_by_id(uuid) TO app_user;--> statement-breakpoint

-- Retenção de webhook_deliveries (30 dias): apaga as entregas recebidas antes de `before`, de todos os
-- tenants, e devolve quantas apagou.
CREATE POLICY security_definer_lookup ON "webhook_deliveries" FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE POLICY security_definer_purge ON "webhook_deliveries" FOR DELETE TO migrator USING (true);--> statement-breakpoint
CREATE FUNCTION purge_webhook_deliveries(before timestamptz)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH deleted AS (DELETE FROM webhook_deliveries WHERE received_at < before RETURNING 1)
  SELECT count(*)::int FROM deleted
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_webhook_deliveries(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_webhook_deliveries(timestamptz) TO app_user;
