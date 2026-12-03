-- Papéis do banco (specs/constitution.md §5 e contracts/modelo-de-dados.md).
-- Idempotente. Roda uma vez por ambiente com um usuário administrador (superusuário local,
-- usuário master no RDS) via `pnpm db:bootstrap`. Não é migração: as senhas não ficam aqui,
-- o script as define a partir de DATABASE_URL e DATABASE_MIGRATOR_URL.
-- CREATE ROLE já cria com NOSUPERUSER e NOBYPASSRLS; não repetimos esses atributos para
-- funcionar também com o usuário master do RDS (que não é superusuário).

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'migrator') THEN
    CREATE ROLE migrator;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'platform_admin') THEN
    CREATE ROLE platform_admin;
  END IF;
END
$$;

-- migrator: dono das tabelas, roda as migrações.
ALTER ROLE migrator WITH LOGIN NOCREATEDB NOCREATEROLE;
-- app_user: conexão da aplicação; nunca dono de tabela, sujeito a RLS.
ALTER ROLE app_user WITH LOGIN NOCREATEDB NOCREATEROLE;
-- platform_admin: sem login próprio; o acesso (só a `tenants`) vem da migração da feature 001.
ALTER ROLE platform_admin WITH NOLOGIN NOCREATEDB NOCREATEROLE;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO migrator', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_user', current_database());
END
$$;

ALTER SCHEMA public OWNER TO migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_user, platform_admin;

-- Tabelas criadas pelo migrator ficam acessíveis ao app_user (o RLS de cada tabela filtra as linhas).
-- Exceções, como `domain_events` sem UPDATE/DELETE, são revogadas na migração que cria a tabela.
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user;

-- withPlatform (packages/db) abre a transação como app_user e faz SET LOCAL ROLE platform_admin.
-- INHERIT FALSE: o app_user não herda os privilégios nem as policies do platform_admin; só os usa
-- depois do SET ROLE (que a API só faz com o PLATFORM_ADMIN_TOKEN válido). Exige Postgres 16.
GRANT platform_admin TO app_user WITH INHERIT FALSE, SET TRUE;

-- Extensões. Criar extensão exige o administrador, por isso ficam aqui.
-- pgvector: base de conhecimento. citext: e-mails sem diferenciar maiúsculas (users, invitations).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;
