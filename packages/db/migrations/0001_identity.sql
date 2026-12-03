CREATE TYPE "public"."actor_type" AS ENUM('user', 'agent', 'system', 'webhook');--> statement-breakpoint
CREATE TYPE "public"."issue_state" AS ENUM('needs_info', 'ready', 'spec_generating', 'spec_review', 'spec_approved', 'implementing', 'quality_check', 'impl_review', 'pr_draft', 'in_code_review', 'done', 'escalated');--> statement-breakpoint
CREATE TYPE "public"."role_key" AS ENUM('tenant_admin', 'tech_lead', 'po', 'developer', 'auditor');--> statement-breakpoint
CREATE TABLE "domain_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "domain_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"project_id" uuid,
	"team_id" uuid,
	"issue_id" uuid,
	"actor_type" "actor_type" NOT NULL,
	"actor_id" text,
	"on_behalf_of_user_id" uuid,
	"event_type" text NOT NULL,
	"from_state" "issue_state",
	"to_state" "issue_state",
	"spec_version" integer,
	"rule_version_ids" uuid[],
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"roles" jsonb NOT NULL,
	"workos_invitation_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_status_check" CHECK ("invitations"."status" in ('pending', 'accepted', 'revoked', 'expired')),
	CONSTRAINT "invitations_roles_not_empty" CHECK (jsonb_typeof("invitations"."roles") = 'array' and jsonb_array_length("invitations"."roles") >= 1)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"issue_tracker_project_key" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "projects_tenant_id_name_key" UNIQUE("tenant_id","name"),
	CONSTRAINT "projects_tenant_id_issue_tracker_project_key_key" UNIQUE("tenant_id","issue_tracker_project_key")
);
--> statement-breakpoint
CREATE TABLE "role_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"project_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" "role_key" NOT NULL,
	"name" text NOT NULL,
	"permissions" text[] NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "roles_tenant_id_key_key" UNIQUE("tenant_id","key")
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"workos_organization_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"gate_iteration_limit" integer DEFAULT 3 NOT NULL,
	"scope_change_approver" text DEFAULT 'po_only' NOT NULL,
	"onboarding_step" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_slug_key" UNIQUE("slug"),
	CONSTRAINT "tenants_workos_organization_id_key" UNIQUE("workos_organization_id"),
	CONSTRAINT "tenants_name_length" CHECK (char_length("tenants"."name") between 2 and 120),
	CONSTRAINT "tenants_slug_format" CHECK ("tenants"."slug" ~ '^[a-z0-9-]{2,40}$'),
	CONSTRAINT "tenants_status_check" CHECK ("tenants"."status" in ('active', 'suspended')),
	CONSTRAINT "tenants_gate_iteration_limit_range" CHECK ("tenants"."gate_iteration_limit" between 1 and 10),
	CONSTRAINT "tenants_scope_change_approver_check" CHECK ("tenants"."scope_change_approver" in ('po_only', 'po_or_tech_lead')),
	CONSTRAINT "tenants_onboarding_step_check" CHECK ("tenants"."onboarding_step" in ('company', 'integrations', 'users', 'rules_and_documents', 'first_project', 'done'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"workos_user_id" text NOT NULL,
	"email" "citext" NOT NULL,
	"name" text NOT NULL,
	"issue_tracker_account_id" text,
	"git_account_login" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "users_tenant_id_email_key" UNIQUE("tenant_id","email"),
	CONSTRAINT "users_tenant_id_workos_user_id_key" UNIQUE("tenant_id","workos_user_id"),
	CONSTRAINT "users_status_check" CHECK ("users"."status" in ('active', 'deactivated'))
);
--> statement-breakpoint
ALTER TABLE "domain_events" ADD CONSTRAINT "domain_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_fk" FOREIGN KEY ("tenant_id","invited_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "domain_events_tenant_occurred_idx" ON "domain_events" USING btree ("tenant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "domain_events_tenant_issue_occurred_idx" ON "domain_events" USING btree ("tenant_id","issue_id","occurred_at");--> statement-breakpoint
CREATE INDEX "domain_events_tenant_type_occurred_idx" ON "domain_events" USING btree ("tenant_id","event_type","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_pending_email_key" ON "invitations" USING btree ("tenant_id","email") WHERE "invitations"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "role_assignments_unique_scope" ON "role_assignments" USING btree ("tenant_id","user_id","role_id",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "users_tenant_id_issue_tracker_account_id_idx" ON "users" USING btree ("tenant_id","issue_tracker_account_id");--> statement-breakpoint
-- ───────────── Parte manual (não gerada pelo drizzle-kit) ─────────────
-- Isolamento por tenant (contracts/modelo-de-dados.md › Convenções). Reversão: migrations/down/0001_identity.sql.
-- nullif(..., ''): depois de uma transação com set_config local, current_setting devolve '' (e não NULL)
-- na mesma conexão; sem o nullif, ''::uuid quebraria a consulta em vez de não devolver linhas.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'roles', 'projects', 'role_assignments', 'invitations', 'domain_events'] LOOP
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

-- tenants: o usuário do tenant lê e atualiza (configurações) só o próprio; o platform_admin (via SET ROLE) vê todos.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenants
  USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY platform_admin_access ON tenants TO platform_admin USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE INSERT, DELETE, TRUNCATE ON tenants FROM app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON tenants TO platform_admin;--> statement-breakpoint

-- Leitura das funções SECURITY DEFINER do login (donas: migrator). Só elas rodam como migrator.
CREATE POLICY security_definer_lookup ON tenants FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE POLICY security_definer_lookup ON users FOR SELECT TO migrator USING (true);--> statement-breakpoint

-- domain_events é append-only: sem UPDATE/DELETE para o app_user e trigger que recusa até o dono.
REVOKE UPDATE, DELETE, TRUNCATE ON domain_events FROM app_user;--> statement-breakpoint
CREATE FUNCTION domain_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'domain_events é append-only: % não é permitido', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;--> statement-breakpoint
CREATE TRIGGER domain_events_append_only
  BEFORE UPDATE OR DELETE ON domain_events
  FOR EACH ROW EXECUTE FUNCTION domain_events_append_only();--> statement-breakpoint
CREATE TRIGGER domain_events_append_only_truncate
  BEFORE TRUNCATE ON domain_events
  FOR EACH STATEMENT EXECUTE FUNCTION domain_events_append_only();--> statement-breakpoint

-- Login: antes de conhecer o tenant, a API só pode ler o mínimo, por estas funções.
CREATE FUNCTION resolve_tenant_by_workos_org(p_workos_organization_id text)
RETURNS TABLE (tenant_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.status FROM tenants t WHERE t.workos_organization_id = p_workos_organization_id
$$;--> statement-breakpoint
CREATE FUNCTION find_user_for_login(p_tenant_id uuid, p_workos_user_id text)
RETURNS TABLE (user_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.status FROM users u WHERE u.tenant_id = p_tenant_id AND u.workos_user_id = p_workos_user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_tenant_by_workos_org(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION find_user_for_login(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_tenant_by_workos_org(text) TO app_user;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION find_user_for_login(uuid, text) TO app_user;
