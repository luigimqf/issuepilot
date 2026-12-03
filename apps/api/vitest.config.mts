import { existsSync } from "node:fs";
import { resolve } from "node:path";
import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// Testes de integração: Postgres real (docker compose ou serviço do CI) + adapter fake de identidade.
const rootEnv = resolve(import.meta.dirname, "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// O esbuild do Vitest não emite metadados de decorators; o SWC emite (injeção de dependência do Nest).
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 15_000,
    env: {
      NODE_ENV: "test",
      IDENTITY_PROVIDER: "fake",
      PLATFORM_ADMIN_TOKEN: process.env.PLATFORM_ADMIN_TOKEN || "test-only-platform-token",
    },
  },
});
