import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Testes de integração do worker: Postgres real (docker compose ou serviço do CI) + adapters fake.
const rootEnv = resolve(import.meta.dirname, "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 15_000,
    env: {
      NODE_ENV: "test",
      // Chave-mestra local só para os testes (32 bytes em base64; não é segredo).
      LOCAL_MASTER_KEY:
        process.env.LOCAL_MASTER_KEY ||
        Buffer.from("test-only-master-key-0123456789a").toString("base64"),
    },
  },
});
