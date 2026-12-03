import { defineConfig, devices } from "@playwright/test";
import { apiUrl, appUrl, usingExternalServers } from "./tests/e2e/urls.js";

const ci = Boolean(process.env.CI);

// Por padrão sobe api e web já compiladas (pnpm test:e2e compila antes).
// Para testar contra o docker compose (proxy que imita o ALB):
//   E2E_APP_URL=http://localhost:3000 E2E_API_URL=http://localhost:3000/api pnpm exec playwright test
export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: appUrl,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: usingExternalServers
    ? undefined
    : [
        {
          command: "pnpm --filter @issue-pilot/api start",
          url: `${apiUrl}/health`,
          env: { API_PORT: new URL(apiUrl).port },
          reuseExistingServer: !ci,
        },
        {
          command: "pnpm --filter @issue-pilot/web start",
          url: appUrl,
          reuseExistingServer: !ci,
        },
      ],
});
