import "server-only";

/**
 * Modo de identidade do console. `fake` só existe para o e2e: a sessão vem de um cookie e a API
 * (que só aceita o adapter fake com NODE_ENV=test) é quem valida. Em qualquer outro caso, AuthKit.
 */
export function identityMode(): "workos" | "fake" {
  return process.env.IDENTITY_PROVIDER === "fake" ? "fake" : "workos";
}

/** O AuthKit precisa destas variáveis; sem elas o login fica indisponível (ex. docker compose sem .env). */
export function workosConfigured(): boolean {
  return Boolean(
    process.env.WORKOS_CLIENT_ID &&
    process.env.WORKOS_API_KEY &&
    process.env.WORKOS_COOKIE_PASSWORD,
  );
}

export function workosRedirectUri(): string | undefined {
  return process.env.WORKOS_REDIRECT_URI || undefined;
}

/** URL da API vista pelo servidor do console (dentro do docker compose, o serviço `api`). */
export function apiBaseUrl(): string {
  return (
    process.env.API_INTERNAL_URL ||
    process.env.API_URL ||
    "http://localhost:3001/api"
  ).replace(/\/$/, "");
}

export const FAKE_SESSION_COOKIE = "ip_fake_session";
