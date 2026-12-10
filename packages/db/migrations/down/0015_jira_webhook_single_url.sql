-- Reversão da 0015_jira_webhook_single_url (pnpm db:migrate:down): tira o lookup do webhook do Jira pelo site
-- e pelos ids de webhook. Não apaga dados.
DROP FUNCTION IF EXISTS jira_integrations_by_webhook(text, text[]);
