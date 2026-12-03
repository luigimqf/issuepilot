// URLs do e2e. Sem variáveis, a api roda direto na porta 3001 e o console na 3000.
export const usingExternalServers = Boolean(process.env.E2E_APP_URL);
export const appUrl = process.env.E2E_APP_URL ?? "http://localhost:3000";
export const apiUrl = process.env.E2E_API_URL ?? "http://localhost:3001/api";
