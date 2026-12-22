CREATE INDEX "domain_events_tenant_project_occurred_idx" ON "domain_events" USING btree ("tenant_id","project_id","occurred_at");--> statement-breakpoint
CREATE INDEX "domain_events_tenant_actor_occurred_idx" ON "domain_events" USING btree ("tenant_id","actor_id","occurred_at");--> statement-breakpoint
-- Parte manual (feature 015, auditoria): só comentários. Os dois índices servem à leitura de GET /audit-events:
-- o de projeto, ao escopo de quem tem `audit.read` só em projetos; o de ator, ao filtro "Pessoa ou agente".
-- `domain_events` não muda de RLS, de grants nem de trigger (continua append-only, migração 0001).
COMMENT ON INDEX domain_events_tenant_project_occurred_idx IS 'Auditoria: eventos de um projeto, por data (feature 015)';--> statement-breakpoint
COMMENT ON INDEX domain_events_tenant_actor_occurred_idx IS 'Auditoria: eventos de um ator, por data (feature 015)';
