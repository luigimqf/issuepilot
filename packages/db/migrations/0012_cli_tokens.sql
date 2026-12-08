CREATE TABLE "cli_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"label" text NOT NULL,
	"plugin_version" text,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cli_tokens_token_hash_key" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "cli_tokens" ADD CONSTRAINT "cli_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_tokens" ADD CONSTRAINT "cli_tokens_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cli_tokens_tenant_id_user_id_idx" ON "cli_tokens" USING btree ("tenant_id","user_id");--> statement-breakpoint

-- Parte manual (o drizzle-kit não gera): RLS, grants e as funções SECURITY DEFINER.
ALTER TABLE "cli_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cli_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "cli_tokens"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- O token nunca é apagado: revogar é preencher revoked_at.
REVOKE DELETE, TRUNCATE ON "cli_tokens" FROM app_user;--> statement-breakpoint

-- Autenticação do CLI: antes de conhecer o tenant, a API só lê o mínimo do token, pelo hash.
-- FORCE RLS vale para o dono: a função definer precisa de policy.
CREATE POLICY security_definer_lookup ON "cli_tokens" FOR SELECT TO migrator USING (true);--> statement-breakpoint
CREATE FUNCTION find_cli_token_by_hash(p_token_hash bytea)
RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid, expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id, c.user_id, c.expires_at, c.revoked_at
  FROM cli_tokens c WHERE c.token_hash = p_token_hash
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION find_cli_token_by_hash(bytea) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION find_cli_token_by_hash(bytea) TO app_user;--> statement-breakpoint

-- Tela de ativação do CLI: empresas ativas em que a mesma pessoa (id do provedor de identidade) tem usuário
-- ativo. As policies security_definer_lookup de tenants e users são da 0001_identity.
CREATE FUNCTION list_tenants_for_workos_user(p_workos_user_id text)
RETURNS TABLE (tenant_id uuid, name text, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.name, u.id
  FROM users u
  JOIN tenants t ON t.id = u.tenant_id
  WHERE u.workos_user_id = p_workos_user_id AND u.status = 'active' AND t.status = 'active'
  ORDER BY t.name, t.id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION list_tenants_for_workos_user(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_tenants_for_workos_user(text) TO app_user;
