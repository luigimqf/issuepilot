// URLs do e2e. Sem variáveis, a api roda direto na porta 3001 e o console na 3000. Com o docker compose no
// ar nessas portas, use outras: E2E_WEB_PORT=3100 E2E_API_PORT=3101 pnpm test:e2e.
export const usingExternalServers = Boolean(process.env.E2E_APP_URL);
const webPort = process.env.E2E_WEB_PORT || "3000";
const apiPort = process.env.E2E_API_PORT || "3001";
export const appUrl = process.env.E2E_APP_URL ?? `http://localhost:${webPort}`;
export const apiUrl = process.env.E2E_API_URL ?? `http://localhost:${apiPort}/api`;
