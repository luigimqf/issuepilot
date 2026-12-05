-- Reversão da 0004_projects_repositories (pnpm db:migrate:down). Destrutiva: apaga repositórios vinculados e
-- entregas de webhook. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS jira_integrations_connected();
DROP FUNCTION IF EXISTS integration_by_github_installation(text);
DROP TABLE IF EXISTS webhook_deliveries;
DROP TABLE IF EXISTS repositories;
DROP TYPE IF EXISTS claude_md_status;
