-- Reversão da 0021_gates (pnpm db:migrate:down). Destrutiva: apaga todas as execuções de gate, a contagem de
-- ciclos e o registro das reversões do plano (o histórico em domain_events fica). Só com aprovação humana fora
-- do ambiente local (AGENTS.md › Nunca).
DROP TABLE IF EXISTS gate_runs;
DROP TYPE IF EXISTS gate_result;
DROP TYPE IF EXISTS gate_agent;
ALTER TABLE plan_tasks DROP CONSTRAINT IF EXISTS plan_tasks_reverted_check;
ALTER TABLE plan_tasks DROP COLUMN IF EXISTS reverted_commit_sha;
ALTER TABLE plan_tasks DROP COLUMN IF EXISTS reverted_at;
ALTER TABLE issues DROP COLUMN IF EXISTS gate_cycle;
