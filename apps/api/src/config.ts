// Configuração da API a partir do ambiente (.env.example lista todas as variáveis).
import { masterKeyConfigFromEnv, type MasterKeyConfig } from "@issue-pilot/integrations";

export interface AppConfig {
  databaseUrl: string;
  redisUrl: string;
  /** Token estático do Platform Admin; sem ele, as rotas /platform/* recusam tudo. */
  platformAdminToken: string | null;
  /** Console (destino dos redirecionamentos do callback OAuth). */
  appUrl: string;
  apiUrl: string;
  /** Base pública das rotas de webhook (`<base>/webhooks/...`); padrão `apiUrl`. Local: túnel HTTPS. */
  webhookBaseUrl: string;
  masterKey: MasterKeyConfig;
  /** Prefixo das filas do BullMQ; o worker que consome usa o mesmo (`QUEUE_PREFIX`). */
  queuePrefix: string;
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Variável DATABASE_URL não definida (veja .env.example).");
  const apiUrl = trimSlash(env.API_URL || "http://localhost:3000/api");
  return {
    databaseUrl,
    redisUrl: env.REDIS_URL || "redis://localhost:6379",
    platformAdminToken: env.PLATFORM_ADMIN_TOKEN || null,
    appUrl: trimSlash(env.APP_URL || "http://localhost:3000"),
    apiUrl,
    webhookBaseUrl: trimSlash(env.WEBHOOK_BASE_URL || apiUrl),
    // A chave em si só é validada no primeiro uso: a API sobe sem ela e só a criptografia falha.
    masterKey: masterKeyConfigFromEnv(env),
    queuePrefix: env.QUEUE_PREFIX || "bull",
  };
}
