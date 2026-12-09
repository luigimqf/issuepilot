DROP INDEX "consistency_findings_open_key";--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "claude_md_content_sha256" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "claude_md_consistency_sha256" text;--> statement-breakpoint
CREATE INDEX "consistency_findings_open_repository_idx" ON "consistency_findings" USING btree ("tenant_id","repository_id") WHERE "consistency_findings"."resolved_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "consistency_findings_open_key" ON "consistency_findings" USING btree ("tenant_id","kind",coalesce("repository_id", '00000000-0000-0000-0000-000000000000'::uuid),"rule_version_ids") WHERE "consistency_findings"."resolved_at" is null;--> statement-breakpoint
-- Parte manual (feature 008). Onboarding guiado: os tenants que já existiam não veem o assistente.
-- `FORCE ROW LEVEL SECURITY` vale para o dono (migrator) e a policy de `tenants` exige `app.tenant_id`: sem
-- desligar o FORCE, este UPDATE não alteraria nenhuma linha. Desliga, marca e religa na mesma transação.
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE tenants SET onboarding_step = 'done' WHERE onboarding_step IS NULL;--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
