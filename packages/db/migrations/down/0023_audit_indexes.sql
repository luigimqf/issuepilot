-- Reversão da 0023_audit_indexes (pnpm db:migrate:down). Só remove os dois índices da auditoria; nenhum dado muda.
DROP INDEX IF EXISTS domain_events_tenant_actor_occurred_idx;
DROP INDEX IF EXISTS domain_events_tenant_project_occurred_idx;
