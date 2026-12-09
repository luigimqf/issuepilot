-- Reversão da 0013_config_health (pnpm db:migrate:down). Perde os hashes do CLAUDE.md e volta o único dos
-- achados abertos ao formato da 0007. Antes, resolve os achados `claude_md_rule` abertos: com o único antigo,
-- dois repositórios em conflito com a mesma versão de regra não cabem. A marcação `done` do onboarding dos
-- tenants não é desfeita (não há como saber quais já tinham concluído o assistente).
UPDATE consistency_findings SET resolved_at = now()
  WHERE kind = 'claude_md_rule' AND resolved_at IS NULL;
DROP INDEX IF EXISTS consistency_findings_open_repository_idx;
DROP INDEX IF EXISTS consistency_findings_open_key;
CREATE UNIQUE INDEX consistency_findings_open_key ON consistency_findings
  USING btree (tenant_id, kind, rule_version_ids) WHERE resolved_at IS NULL;
ALTER TABLE repositories DROP COLUMN IF EXISTS claude_md_consistency_sha256;
ALTER TABLE repositories DROP COLUMN IF EXISTS claude_md_content_sha256;
