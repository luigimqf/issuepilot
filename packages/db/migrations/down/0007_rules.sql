-- Reversão da 0007_rules (pnpm db:migrate:down). Destrutiva: apaga regras, versões, achados de consistência
-- e o registro de consumo de IA. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS tenants_with_pending_rule_consistency();
DROP TABLE IF EXISTS consistency_findings;
DROP TABLE IF EXISTS ai_usage_records;
DROP TABLE IF EXISTS rule_versions;
DROP TABLE IF EXISTS rules;
DROP FUNCTION IF EXISTS reject_append_only_change();
DROP TYPE IF EXISTS consistency_kind;
DROP TYPE IF EXISTS ai_operation;
DROP TYPE IF EXISTS rule_status;
DROP TYPE IF EXISTS rule_severity;
DROP TYPE IF EXISTS rule_category;
DROP TYPE IF EXISTS scope_type;
