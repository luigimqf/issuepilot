-- Reversão da 0019_feedback (pnpm db:migrate:down). Destrutiva: apaga todos os feedbacks, pedidos de override
-- e mudanças de escopo (o histórico em domain_events fica; spec_versions.created_from_feedback_id continua
-- preenchido, sem a FK). Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP INDEX IF EXISTS spec_versions_feedback_key;
ALTER TABLE spec_versions DROP CONSTRAINT IF EXISTS spec_versions_feedback_fk;
DROP TABLE IF EXISTS scope_changes;
DROP TABLE IF EXISTS overrides;
DROP TABLE IF EXISTS feedbacks;
DROP TYPE IF EXISTS scope_change_status;
DROP TYPE IF EXISTS override_status;
DROP TYPE IF EXISTS feedback_outcome;
DROP TYPE IF EXISTS feedback_source;
DROP TYPE IF EXISTS checkpoint;
