-- Reversão da 0001_identity (pnpm db:migrate:down). Destrutiva: apaga as tabelas de identidade e os eventos.
-- Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP FUNCTION IF EXISTS find_user_for_login(uuid, text);
DROP FUNCTION IF EXISTS resolve_tenant_by_workos_org(text);
DROP TABLE IF EXISTS domain_events;
DROP FUNCTION IF EXISTS domain_events_append_only();
DROP TABLE IF EXISTS role_assignments;
DROP TABLE IF EXISTS invitations;
DROP TABLE IF EXISTS roles;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS tenants;
DROP TYPE IF EXISTS role_key;
DROP TYPE IF EXISTS issue_state;
DROP TYPE IF EXISTS actor_type;
