-- Reversão da 0002_integrations (pnpm db:migrate:down). Destrutiva: apaga integrações, credenciais cifradas,
-- chaves de dados e mapeamentos de status. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS jira_webhooks_due_for_refresh(timestamptz);
DROP TABLE IF EXISTS status_mappings;
DROP TABLE IF EXISTS integrations;
DROP TABLE IF EXISTS tenant_data_keys;
DROP TYPE IF EXISTS integration_status;
DROP TYPE IF EXISTS integration_provider;
DROP TYPE IF EXISTS integration_kind;
