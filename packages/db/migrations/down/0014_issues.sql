-- Reversão da 0014_issues (pnpm db:migrate:down). Destrutiva: apaga todas as tarefas da pipeline (o
-- histórico em domain_events fica, sem a tarefa). Só com aprovação humana fora do ambiente local
-- (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS purge_webhook_deliveries(timestamptz);
DROP POLICY IF EXISTS security_definer_purge ON "webhook_deliveries";
DROP POLICY IF EXISTS security_definer_lookup ON "webhook_deliveries";
DROP FUNCTION IF EXISTS jira_integration_by_id(uuid);
DROP FUNCTION IF EXISTS issues_pending_sync(timestamptz);
DROP FUNCTION IF EXISTS issues_spec_generating_timed_out(timestamptz);
ALTER TABLE "ai_usage_records" DROP CONSTRAINT IF EXISTS "ai_usage_records_issue_fk";
DROP TABLE IF EXISTS issues;
