-- Reversão da 0012_cli_tokens (pnpm db:migrate:down). Destrutiva: apaga todos os tokens de CLI (os devs
-- precisam rodar /issue-pilot:login de novo). Só com aprovação humana fora do ambiente local
-- (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS list_tenants_for_workos_user(text);
DROP FUNCTION IF EXISTS find_cli_token_by_hash(bytea);
DROP TABLE IF EXISTS cli_tokens;
