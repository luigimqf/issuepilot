-- Webhook do Jira em URL única do app (ADR-0012): a rota `POST /webhooks/jira` não traz o id da integração.
-- O tenant sai do site (`context.cloudId` do JWT) e do webhook que casou (`matchedWebhookIds`).
-- A policy security_definer_lookup de integrations é da 0002_integrations.
-- Bancos que aplicaram uma versão anterior da 0014 (ainda não publicada) tinham `jira_integration_by_id`, o
-- lookup pela rota com o id da integração: ela sai aqui.
DROP FUNCTION IF EXISTS jira_integration_by_id(uuid);--> statement-breakpoint
CREATE FUNCTION jira_integrations_by_webhook(p_cloud_id text, p_webhook_ids text[])
RETURNS TABLE (tenant_id uuid, integration_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM integrations i
  WHERE i.provider = 'jira' AND i.status <> 'disconnected'
    AND i.external_account_id = p_cloud_id
    AND i.webhook_external_ids && p_webhook_ids
  ORDER BY i.created_at, i.id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION jira_integrations_by_webhook(text, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION jira_integrations_by_webhook(text, text[]) TO app_user;
