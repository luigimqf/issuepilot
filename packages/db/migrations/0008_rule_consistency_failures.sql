ALTER TABLE "rules" ADD COLUMN "consistency_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint

-- ───── Parte manual ─────

-- A varredura diária ignora a versão que já chegou ao teto de respostas inutilizáveis do modelo (recusa,
-- corte, formato): sem isso, uma regra que sempre provoca recusa seria reenviada todo dia, para sempre.
-- O teto vem do worker (RULE_CONSISTENCY_MAX_FAILURES em @issue-pilot/domain).
DROP FUNCTION tenants_with_pending_rule_consistency();--> statement-breakpoint
CREATE FUNCTION tenants_with_pending_rule_consistency(max_failures integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT r.tenant_id FROM rules r
  WHERE r.status = 'active'
    AND (r.consistency_checked_version IS NULL OR r.consistency_checked_version < r.current_version)
    AND r.consistency_failures < max_failures
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION tenants_with_pending_rule_consistency(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenants_with_pending_rule_consistency(integer) TO app_user;
