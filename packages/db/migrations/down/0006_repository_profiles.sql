-- Reversão da 0006_repository_profiles (pnpm db:migrate:down). Destrutiva: apaga os perfis próprios dos
-- repositórios. Só com aprovação humana fora do ambiente local (AGENTS.md › Nunca).
DROP TABLE IF EXISTS repository_profiles;
