-- Reversão da 0022_pull_requests (pnpm db:migrate:down). Destrutiva: apaga os PRs das tarefas, a aprovação do
-- checkpoint 2 e a ligação dos feedbacks do revisor com a revisão (o histórico em domain_events fica). Só com
-- aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP INDEX IF EXISTS feedbacks_review_key;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS external_review_url;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS external_review_id;
ALTER TABLE issues DROP COLUMN IF EXISTS impl_approved_gate_cycle;
DROP TABLE IF EXISTS pull_requests;
DROP TYPE IF EXISTS pull_request_state;
