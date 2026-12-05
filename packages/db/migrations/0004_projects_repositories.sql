CREATE TYPE "public"."claude_md_status" AS ENUM('unknown', 'missing', 'invalid', 'valid');--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" "integration_provider" NOT NULL,
	"external_id" text NOT NULL,
	"full_name" text NOT NULL,
	"default_branch" text NOT NULL,
	"claude_md_status" "claude_md_status" DEFAULT 'unknown' NOT NULL,
	"claude_md_commit_sha" text,
	"claude_md_missing_sections" text[] DEFAULT '{}'::text[] NOT NULL,
	"claude_md_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repositories_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "repositories_tenant_id_provider_external_id_key" UNIQUE("tenant_id","provider","external_id"),
	CONSTRAINT "repositories_tenant_id_full_name_key" UNIQUE("tenant_id","full_name")
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider" "integration_provider" NOT NULL,
	"delivery_id" text NOT NULL,
	"event_type" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_tenant_id_provider_delivery_id_key" UNIQUE("tenant_id","provider","delivery_id")
);
--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- ───── Parte manual (RLS, policies e funções SECURITY DEFINER) ─────

-- RLS forçado com o padrão nullif (AGENTS.md): '' depois de uma transação com set_config local.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['repositories', 'webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;--> statement-breakpoint

-- Webhook do GitHub (ADR-0008): o tenant vem da instalação. Devolve só (tenant_id, integration_id) de integração
-- não desconectada; o resto é lido depois com withTenant. Usa a policy security_definer_lookup de integrations
-- (criada na 0002).
CREATE FUNCTION integration_by_github_installation(p_installation_id text)
RETURNS TABLE (tenant_id uuid, integration_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM integrations i
  WHERE i.provider = 'github' AND i.status <> 'disconnected' AND i.external_account_id = p_installation_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION integration_by_github_installation(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION integration_by_github_installation(text) TO app_user;--> statement-breakpoint

-- Reconciliação diária do webhook do Jira (worker): as integrações Jira conectadas, entre tenants.
CREATE FUNCTION jira_integrations_connected()
RETURNS TABLE (tenant_id uuid, integration_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM integrations i
  WHERE i.provider = 'jira' AND i.status = 'connected'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION jira_integrations_connected() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION jira_integrations_connected() TO app_user;
