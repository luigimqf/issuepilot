// `pnpm test`: roda os testes de todos os pacotes (Turborepo) e, no fim, limpa o que eles deixaram na base
// de conhecimento (ver tests/support/retire-test-knowledge.ts). A limpeza é uma só, depois de tudo: feita
// por pacote, a de um pacote marcaria versões que outro ainda está testando em paralelo.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import retireTestKnowledge from "../../tests/support/retire-test-knowledge.js";

// Só a URL do banco é lida do .env: carregar o arquivo inteiro passaria o NODE_ENV dele aos testes.
const rootEnv = resolve(import.meta.dirname, "../../.env");
const adminUrl =
  process.env.DATABASE_ADMIN_URL ??
  (existsSync(rootEnv) ? parseEnv(readFileSync(rootEnv, "utf8")).DATABASE_ADMIN_URL : undefined);

const cleanup = await retireTestKnowledge(adminUrl);
const run = spawnSync("turbo", ["run", "test", ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: true,
});
await cleanup();
process.exit(run.status ?? 1);
