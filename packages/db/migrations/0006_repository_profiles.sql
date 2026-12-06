CREATE TABLE "repository_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"stack" text,
	"test_command" text,
	"lint_command" text,
	"typecheck_command" text,
	"build_command" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_profiles_tenant_id_repository_id_key" UNIQUE("tenant_id","repository_id")
);
--> statement-breakpoint
ALTER TABLE "repository_profiles" ADD CONSTRAINT "repository_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_profiles" ADD CONSTRAINT "repository_profiles_repository_fk" FOREIGN KEY ("tenant_id","repository_id") REFERENCES "public"."repositories"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- ───── Parte manual (RLS e policy) ─────

-- RLS forçado com o padrão nullif (AGENTS.md): '' depois de uma transação com set_config local.
ALTER TABLE "repository_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "repository_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "repository_profiles"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
