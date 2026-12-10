-- Reversão da 0015_jira_webhook_single_url (pnpm db:migrate:down): volta o lookup pelo id da integração
-- (rota antiga `POST /webhooks/jira/{integrationId}`, ADR-0008). Não apaga dados.
DROP FUNCTION IF EXISTS jira_integrations_by_webhook(text, text[]);
CREATE FUNCTION jira_integration_by_id(p_integration_id uuid)
RETURNS TABLE (tenant_id uuid, integration_id uuid, external_account_id text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id, i.external_account_id, i.status::text
  FROM integrations i WHERE i.provider = 'jira' AND i.id = p_integration_id
$$;
REVOKE ALL ON FUNCTION jira_integration_by_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jira_integration_by_id(uuid) TO app_user;
