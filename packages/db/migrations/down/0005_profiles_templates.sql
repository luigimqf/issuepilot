-- Reversão da 0005_profiles_templates (pnpm db:migrate:down). Destrutiva: apaga o perfil da empresa, os perfis
-- de projeto e os templates de tarefa. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP TABLE IF EXISTS issue_templates;
DROP TABLE IF EXISTS project_profiles;
DROP TABLE IF EXISTS company_profiles;
DROP TYPE IF EXISTS issue_type;
