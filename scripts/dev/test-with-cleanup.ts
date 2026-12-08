// `pnpm test`: roda os testes de todos os pacotes (Turborepo) e limpa o que eles deixam na base de
// conhecimento (ver tests/support/retire-test-knowledge.ts): durante a execução, só as versões com mais de 2
// minutos (as de um teste em andamento ficam); no fim, todas. O Turborepo roda num processo filho assíncrono
// para a marcação periódica rodar enquanto isso.
import { spawn } from "node:child_process";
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
const status = await new Promise<number>((resolveStatus) => {
  const child = spawn("turbo", ["run", "test", ...process.argv.slice(2)], {
    stdio: "inherit",
    shell: true,
  });
  child.on("error", () => resolveStatus(1));
  child.on("close", (code) => resolveStatus(code ?? 1));
});
await cleanup();
process.exit(status);
