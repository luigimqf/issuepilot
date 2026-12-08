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
      // Chave-mestra local só para os testes (32 bytes em base64; não é segredo).
      KMS_PROVIDER: "local",
      LOCAL_MASTER_KEY:
        process.env.LOCAL_MASTER_KEY ||
        Buffer.from("test-only-master-key-0123456789a").toString("base64"),
      // A API não sobe sem o bucket (feature 006); o health.test usa o createApp real. Nenhum teste fala com o S3.
      S3_BUCKET: process.env.S3_BUCKET || "test-only-bucket",
    },
  },
});
