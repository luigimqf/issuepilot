-- Reversão da 0016_issue_intake (pnpm db:migrate:down): a varredura volta a comparar `updated_at` e as duas
-- colunas saem. Perde o resultado da DoR gravado em cada tarefa (`dor_result`); as tarefas ficam.
CREATE OR REPLACE FUNCTION issues_pending_sync(before timestamptz)
RETURNS TABLE (tenant_id uuid, issue_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.tenant_id, i.id FROM issues i
  WHERE i.external_sync_status = 'pending' AND i.updated_at < before
  ORDER BY i.updated_at
$$;
REVOKE ALL ON FUNCTION issues_pending_sync(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION issues_pending_sync(timestamptz) TO app_user;
ALTER TABLE "issues" DROP CONSTRAINT IF EXISTS "issues_dor_result_check";
ALTER TABLE "issues" DROP COLUMN IF EXISTS "external_sync_requested_at";
ALTER TABLE "issues" DROP COLUMN IF EXISTS "dor_result";
