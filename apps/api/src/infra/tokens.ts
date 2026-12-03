// Tokens de injeção de dependência da infraestrutura (fornecedores entram só por interface).

export const APP_CONFIG = Symbol("APP_CONFIG");
/** `DbClient` de @issue-pilot/db (conexão app_user). */
export const DB_CLIENT = Symbol("DB_CLIENT");
/** `IdentityProvider` de @issue-pilot/integrations (WorkOS ou fake). */
export const IDENTITY_PROVIDER = Symbol("IDENTITY_PROVIDER");
