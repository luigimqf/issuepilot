CREATE TYPE "public"."integration_kind" AS ENUM('issue_tracker', 'git');--> statement-breakpoint
CREATE TYPE "public"."integration_provider" AS ENUM('jira', 'github');--> statement-breakpoint
CREATE TYPE "public"."integration_status" AS ENUM('connected', 'error', 'disconnected');--> statement-breakpoint
CREATE TABLE "integrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "integration_kind" NOT NULL,
	"provider" "integration_provider" NOT NULL,
	"status" "integration_status" NOT NULL,
	"external_account" text NOT NULL,
	"external_account_id" text NOT NULL,
	"granted_scopes" text[] NOT NULL,
	"encrypted_credentials" "bytea",
	"webhook_external_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"webhook_expires_at" timestamp with time zone,
	"webhook_jql" text,
	"last_tested_at" timestamp with time zone,
	"last_test_error" text,
	"connected_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrations_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "integrations_tenant_id_kind_key" UNIQUE("tenant_id","kind")
);
--> statement-breakpoint
CREATE TABLE "status_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid,
	"state" "issue_state" NOT NULL,
	"external_status" text,
	"external_status_name" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "status_mappings_status_or_label" CHECK ("status_mappings"."external_status" is not null or cardinality("status_mappings"."labels") > 0)
);
--> statement-breakpoint
CREATE TABLE "tenant_data_keys" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_data_key" "bytea" NOT NULL,
	"master_key_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_connected_by_fk" FOREIGN KEY ("tenant_id","connected_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_mappings" ADD CONSTRAINT "status_mappings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_mappings" ADD CONSTRAINT "status_mappings_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_data_keys" ADD CONSTRAINT "tenant_data_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "integrations_github_installation_key" ON "integrations" USING btree ("provider","external_account_id") WHERE "integrations"."provider" = 'github' and "integrations"."status" <> 'disconnected';--> statement-breakpoint
CREATE UNIQUE INDEX "status_mappings_scope_state_key" ON "status_mappings" USING btree ("tenant_id",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid),"state");--> statement-breakpoint

-- ───── Parte manual (RLS, policies, grants e backfill) ─────

-- RLS forçado com o padrão nullif (AGENTS.md): '' depois de uma transação com set_config local.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integrations', 'status_mappings', 'tenant_data_keys'] LOOP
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

-- A chave de dados do tenant não muda nem some pela aplicação (a exclusão do tenant é rotina dedicada).
REVOKE UPDATE, DELETE, TRUNCATE ON tenant_data_keys FROM app_user;--> statement-breakpoint

-- Renovação dos webhooks do Jira (worker): acha, entre tenants, as integrações a renovar.
-- Devolve só (tenant_id, integration_id); o resto é lido depois com withTenant.
CREATE POLICY security_definer_lookup ON integrations FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE FUNCTION jira_webhooks_due_for_refresh(p_before timestamptz)
RETURNS TABLE (tenant_id uuid, integration_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM integrations i
  WHERE i.provider = 'jira' AND i.status <> 'disconnected'
    AND i.webhook_expires_at IS NOT NULL AND i.webhook_expires_at <= p_before
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION jira_webhooks_due_for_refresh(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION jira_webhooks_due_for_refresh(timestamptz) TO app_user;--> statement-breakpoint

-- Backfill: mapeamento padrão só com labels (ip:<estado>) para os tenants que já existem.
-- O FORCE RLS vale para o migrator: define o tenant antes de inserir. Ids v4 só neste backfill
-- (o Postgres 16 não gera v7; a aplicação gera v7 nos tenants novos).
DO $$
DECLARE
  tenant record;
BEGIN
  FOR tenant IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', tenant.id::text, true);
    INSERT INTO status_mappings (id, tenant_id, project_id, state, external_status, labels)
    SELECT gen_random_uuid(), tenant.id, NULL, s.state, NULL, ARRAY['ip:' || s.state::text]
    FROM unnest(enum_range(NULL::issue_state)) AS s(state)
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
