// pnpm platform:create-tenant --name <nome> --slug <slug> --admin <email>
// Script de operação do Platform Admin (RF-026, Q12): chama POST /platform/tenants com PLATFORM_ADMIN_TOKEN.
// Cria a organização no WorkOS, o tenant com os 5 papéis base e envia o convite do primeiro Tenant Admin.
// Variáveis: API_URL (padrão http://localhost:3000/api) e PLATFORM_ADMIN_TOKEN (lidas do .env da raiz).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = "Uso: pnpm platform:create-tenant --name <nome> --slug <slug> --admin <email>";
const INVALID_TOKEN = "Token de plataforma inválido.";

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

type Env = Record<string, string | undefined>;

/** Executa o script e devolve o código de saída (0 ok, 1 falha, 2 uso incorreto). */
export async function runCreateTenant(argv: string[], env: Env, io: Output): Promise<number> {
  let values: { name?: string; slug?: string; admin?: string };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { name: { type: "string" }, slug: { type: "string" }, admin: { type: "string" } },
      strict: true,
    }));
  } catch {
    io.err(USAGE);
    return 2;
  }
  if (!values.name || !values.slug || !values.admin) {
    io.err(USAGE);
    return 2;
  }

  const token = env.PLATFORM_ADMIN_TOKEN;
  if (!token) {
    io.err(INVALID_TOKEN);
    return 1;
  }

  const apiUrl = (env.API_URL || "http://localhost:3000/api").replace(/\/$/, "");
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/platform/tenants`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: values.name, slug: values.slug, adminEmail: values.admin }),
    });
  } catch {
    io.err(`Não foi possível falar com a API em ${apiUrl}. Ela está no ar? (veja API_URL)`);
    return 1;
  }

  const body = (await response.json().catch(() => null)) as {
    name?: string;
    slug?: string;
    message?: string;
    details?: Array<{ field?: string; message?: string }>;
  } | null;

  if (response.status === 201) {
    io.out(`Tenant "${body?.name}" (${body?.slug}) criado.`);
    io.out(`Convite enviado para ${values.admin}.`);
    return 0;
  }
  if (response.status === 401) {
    io.err(INVALID_TOKEN);
    return 1;
  }
  io.err(body?.message ?? `Erro inesperado da API (HTTP ${response.status}).`);
  for (const detail of body?.details ?? []) io.err(`  - ${detail.field}: ${detail.message}`);
  return 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const rootEnv = resolve(import.meta.dirname, "../../.env");
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const code = await runCreateTenant(process.argv.slice(2), process.env, {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
  process.exitCode = code;
}
