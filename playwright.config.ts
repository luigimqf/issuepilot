import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import { apiUrl, appUrl, usingExternalServers } from "./tests/e2e/urls.js";

const ci = Boolean(process.env.CI);

// Banco e credenciais locais vêm do .env (no CI, das variáveis do job).
const rootEnv = resolve(import.meta.dirname, ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
// O e2e usa os adapters fake de identidade e de integrações: a API só os aceita com NODE_ENV=test.
process.env.PLATFORM_ADMIN_TOKEN ||= "e2e-only-platform-token";

const testEnv = {
  NODE_ENV: "test",
  IDENTITY_PROVIDER: "fake",
  INTEGRATIONS_PROVIDER: "fake",
  // IA do servidor com respostas fixas, sem rede (o worker confere a consistência regra × regra).
  AI_PROVIDER: "fake",
  // Base de conhecimento sem rede: embeddings determinísticos e storage em arquivo. A API grava o arquivo e
  // o worker o lê, então os dois processos usam a mesma pasta.
  EMBEDDINGS_PROVIDER: "fake",
  // A ingestão do fake espera 2 s: a tela chega a mostrar "Na fila"/"Indexando" antes de "Indexado" (sem o
  // atraso, o worker termina antes de a lista ser recarregada e o cenário de upload fica instável).
  EMBEDDINGS_FAKE_DELAY_MS: "2000",
  STORAGE_PROVIDER: "fake",
  STORAGE_FAKE_DIR: join(tmpdir(), "issue-pilot-e2e-storage"),
  // Filas com prefixo próprio: o Redis é o mesmo do docker compose, e o worker de lá (modo real) não pode
  // consumir os jobs do teste. A API e o worker do e2e usam o mesmo prefixo.
  QUEUE_PREFIX: "e2e",
  PLATFORM_ADMIN_TOKEN: process.env.PLATFORM_ADMIN_TOKEN,
};

// Testes de aceite: os .feature de tests/acceptance viram testes do Playwright (playwright-bdd).
const acceptanceDir = defineBddConfig({
  features: "tests/acceptance/*.feature",
  steps: "tests/acceptance/steps/*.ts",
  outputDir: ".features-gen",
});

// Por padrão sobe api, worker e web já compilados (pnpm test:e2e compila antes).
// Para testar contra o docker compose (proxy que imita o ALB), o compose precisa rodar com
// NODE_ENV=test e IDENTITY_PROVIDER=fake:
//   E2E_APP_URL=http://localhost:3000 E2E_API_URL=http://localhost:3000/api pnpm exec playwright test
export default defineConfig({
  // No fim, marca como já sugeridas as versões de documento dos tenants criados nesta execução (o worker
  // do compose, em modo real, chamaria a Claude API para elas).
  globalSetup: "./tests/support/retire-test-knowledge.ts",
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: appUrl,
    trace: "on-first-retry",
  },
  projects: [
    { name: "e2e", testDir: "./tests/e2e", use: { ...devices["Desktop Chrome"] } },
    { name: "aceite", testDir: acceptanceDir, use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: usingExternalServers
    ? undefined
    : [
        {
          command: "pnpm --filter @issue-pilot/api start",
          url: `${apiUrl}/health`,
          // Sem o proxy do compose: as URLs públicas apontam direto para api e console (callbacks OAuth).
          env: {
            ...testEnv,
            API_PORT: new URL(apiUrl).port,
            API_URL: apiUrl,
            APP_URL: appUrl,
            JIRA_OAUTH_REDIRECT_URI: `${apiUrl}/integrations/jira/oauth/callback`,
          },
          reuseExistingServer: !ci,
        },
        {
          // Sem porta HTTP: o Playwright espera a linha "worker pronto" no stdout.
          command: "pnpm --filter @issue-pilot/worker start",
          wait: { stdout: /worker pronto/ },
          env: { ...testEnv, API_URL: apiUrl },
          reuseExistingServer: false,
        },
        {
          command: `pnpm --filter @issue-pilot/web exec next start --port ${new URL(appUrl).port}`,
          url: `${appUrl}/login`,
          // API_URL/APP_URL públicos: o console grava o cookie do state no Path do callback da API.
          env: { ...testEnv, API_INTERNAL_URL: apiUrl, API_URL: apiUrl, APP_URL: appUrl },
          reuseExistingServer: !ci,
        },
      ],
});
