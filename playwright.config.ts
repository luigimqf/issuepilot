import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import { apiUrl, appUrl, usingExternalServers } from "./tests/e2e/urls.js";
import { E2E_FAKE_JIRA_DIR, E2E_STORAGE_DIR } from "./tests/support/e2e-storage.js";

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
  STORAGE_FAKE_DIR: E2E_STORAGE_DIR,
  // Filas com prefixo próprio: o Redis é o mesmo do docker compose, e o worker de lá (modo real) não pode
  // consumir os jobs do teste. A API e o worker do e2e usam o mesmo prefixo.
  QUEUE_PREFIX: "e2e",
  // Sem os jobs agendados: as varreduras olham qualquer tenant do banco local, e este worker roda com
  // fornecedores fake (gravaria regras sugeridas fake e marcaria "Falhou" versões de tenants reais).
  WORKER_SCHEDULERS: "off",
  PLATFORM_ADMIN_TOKEN: process.env.PLATFORM_ADMIN_TOKEN,
  // CLI (feature 007): todos os cenários saem do mesmo IP e do mesmo punhado de usuários, então os limites
  // por minuto ficam altos (os limites reais são cobertos nos testes da API), e o device flow consulta a
  // cada 1 s para os cenários de login não esperarem 5 s por consulta.
  RATE_LIMIT_DEVICE_FLOW_PER_IP_PER_MINUTE: "100000",
  RATE_LIMIT_DEVICE_APPROVAL_PER_USER_PER_MINUTE: "100000",
  RATE_LIMIT_KEY_PREFIX: "e2e:",
  CLI_DEVICE_POLL_INTERVAL_SECONDS: "1",
  // Saúde da configuração (feature 008): versão mínima do plugin fixa (o cenário "Plugin incompatível" a
  // cita) e a checagem CLAUDE.md × regra sem a espera de 60 s.
  PLUGIN_MIN_VERSION: "0.1.0",
  CLAUDE_MD_CONSISTENCY_DELAY_MS: "0",
  // Sincronização com o Jira (feature 009): a espera entre tentativas começa em 200 ms (em produção, 1 min),
  // para os cenários "Jira indisponível" e "Falha permanente" não levarem horas (8 tentativas ≈ 25 s).
  ISSUE_SYNC_BACKOFF_BASE_MS: "200",
  // Entrada na pipeline (feature 010): o fake do Jira guarda tarefas e comentários numa pasta que a API, o
  // worker e os testes compartilham.
  INTEGRATIONS_FAKE_DIR: E2E_FAKE_JIRA_DIR,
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
  // Marca como já sugeridas as versões de documento e como conferidas as regras ativas dos tenants criados
  // nesta execução (o worker do compose, em modo real, chamaria a Claude API para elas).
  globalSetup: "./tests/support/retire-test-ai-work.ts",
  // Apaga as pastas do storage fake e do fake do Jira da execução.
  globalTeardown: "./tests/support/e2e-storage.ts",
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: appUrl,
    trace: "on-first-retry",
  },
  projects: [
    { name: "e2e", testDir: "./tests/e2e", use: { ...devices["Desktop Chrome"] } },
    // Os cenários que rodam três iterações de quality gates (Git e MCP server de verdade) levam de 26 a 31 s
    // com os outros em paralelo: o limite padrão de 30 s falhava de forma intermitente.
    {
      name: "aceite",
      testDir: acceptanceDir,
      timeout: 60_000,
      use: { ...devices["Desktop Chrome"] },
    },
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
          // O fake de GitHub do worker é outro processo: as instalações conectadas pela API contam como
          // instaladas, com os repositórios fixos (checagem CLAUDE.md × regra, feature 008).
          env: { ...testEnv, API_URL: apiUrl, INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS: "on" },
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
