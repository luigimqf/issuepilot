-- Reversão da 0017_specs (pnpm db:migrate:down). Destrutiva: apaga todas as specs, versões e tarefas do
-- plano (o histórico em domain_events fica). Só com aprovação humana fora do ambiente local
-- (AGENTS.md › Nunca).
DROP TABLE IF EXISTS plan_tasks;
DROP TABLE IF EXISTS spec_versions;
DROP TABLE IF EXISTS specs;
DROP TYPE IF EXISTS plan_task_status;
