-- Reversão da 0008_rule_consistency_failures (pnpm db:migrate:down). Perde só o contador de falhas da
-- checagem de consistência; a função da varredura volta a não ter teto.
DROP FUNCTION IF EXISTS tenants_with_pending_rule_consistency(integer);
CREATE FUNCTION tenants_with_pending_rule_consistency()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT r.tenant_id FROM rules r
  WHERE r.status = 'active'
    AND (r.consistency_checked_version IS NULL OR r.consistency_checked_version < r.current_version)
$$;
REVOKE ALL ON FUNCTION tenants_with_pending_rule_consistency() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenants_with_pending_rule_consistency() TO app_user;
ALTER TABLE rules DROP COLUMN IF EXISTS consistency_failures;
