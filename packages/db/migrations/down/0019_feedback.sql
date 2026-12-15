-- Reversão da 0019_feedback (pnpm db:migrate:down). Destrutiva: apaga todos os feedbacks, pedidos de override
-- e mudanças de escopo, e limpa spec_versions.created_from_feedback_id (o histórico em domain_events fica).
-- Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP INDEX IF EXISTS spec_versions_feedback_key;
ALTER TABLE spec_versions DROP CONSTRAINT IF EXISTS spec_versions_feedback_fk;
-- A coluna apontaria para feedbacks que deixam de existir, e a FK não entraria ao reaplicar a 0019. A tabela
-- é somente inserção e tem FORCE ROW LEVEL SECURITY: sem tenant definido o UPDATE não enxerga linha nenhuma
-- e o trigger rejeita a mudança; os dois são tirados só para esta limpeza e voltam em seguida.
ALTER TABLE spec_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE spec_versions DISABLE TRIGGER spec_versions_append_only;
UPDATE spec_versions SET created_from_feedback_id = NULL WHERE created_from_feedback_id IS NOT NULL;
ALTER TABLE spec_versions ENABLE TRIGGER spec_versions_append_only;
ALTER TABLE spec_versions FORCE ROW LEVEL SECURITY;
DROP TABLE IF EXISTS scope_changes;
DROP TABLE IF EXISTS overrides;
DROP TABLE IF EXISTS feedbacks;
DROP TYPE IF EXISTS scope_change_status;
DROP TYPE IF EXISTS override_status;
DROP TYPE IF EXISTS feedback_outcome;
DROP TYPE IF EXISTS feedback_source;
DROP TYPE IF EXISTS checkpoint;
