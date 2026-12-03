// Configuração da API a partir do ambiente (.env.example lista todas as variáveis).

export interface AppConfig {
  databaseUrl: string;
  /** Token estático do Platform Admin; sem ele, as rotas /platform/* recusam tudo. */
  platformAdminToken: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Variável DATABASE_URL não definida (veja .env.example).");
  return {
    databaseUrl,
    platformAdminToken: env.PLATFORM_ADMIN_TOKEN || null,
  };
}
