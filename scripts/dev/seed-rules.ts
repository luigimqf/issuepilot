// pnpm db:seed:rules --tenant <slug>
// Script de desenvolvimento (feature 005): grava num tenant existente as três regras de exemplo do documento
// de visão ("Nunca registrar dados pessoais em logs", "Toda rota pública exige autenticação", "Migrações
// precisam ser reversíveis"), ativas na versão 1. Pode ser repetido: regra já existente é pulada.
// Variáveis: DATABASE_URL (lida do .env da raiz). Não roda com NODE_ENV=production.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createDbClient, identityRepo } from "@issue-pilot/db";
import { seedExampleRules } from "@issue-pilot/rules";

const USAGE = "Uso: pnpm db:seed:rules --tenant <slug>";

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

type Env = Record<string, string | undefined>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Executa o script e devolve o código de saída (0 ok, 1 falha, 2 uso incorreto). */
export async function runSeedRules(argv: string[], env: Env, io: Output): Promise<number> {
  let values: { tenant?: string };
  try {
    ({ values } = parseArgs({ args: argv, options: { tenant: { type: "string" } }, strict: true }));
  } catch {
    io.err(USAGE);
    return 2;
  }
  if (!values.tenant) {
    io.err(USAGE);
    return 2;
  }
  if (env.NODE_ENV === "production") {
    io.err("pnpm db:seed:rules não roda em produção (NODE_ENV=production).");
    return 1;
  }
  if (!env.DATABASE_URL) {
    io.err("Variável DATABASE_URL não definida (veja .env.example).");
    return 1;
  }

  const slug = values.tenant;
  const db = createDbClient(env.DATABASE_URL, { max: 1 });
  try {
    const tenant = await db.withPlatform((tx) => identityRepo.findTenantBySlug(tx, slug));
    if (!tenant) {
      io.err(`Tenant "${slug}" não encontrado. Confira o slug.`);
      return 1;
    }
    const { created, skipped } = await seedExampleRules(db, tenant.id);
    const where = `"${tenant.name}" (${tenant.slug})`;
    if (created.length === 0) {
      io.out(
        `Nenhuma regra criada: as ${skipped.length} regras de exemplo já existem em ${where}.`,
      );
      return 0;
    }
    const already =
      skipped.length > 0 ? ` ${plural(skipped.length, "já existia", "já existiam")}.` : "";
    io.out(
      `${plural(created.length, "regra de exemplo criada", "regras de exemplo criadas")} em ${where}.${already}`,
    );
    for (const title of created) io.out(`  - ${title}`);
    return 0;
  } catch {
    // Nunca a mensagem do erro de banco: ela traz os parâmetros da consulta.
    io.err("Não foi possível gravar as regras. O banco está no ar e migrado? (veja DATABASE_URL)");
    return 1;
  } finally {
    await db.close();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const rootEnv = resolve(import.meta.dirname, "../../.env");
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const code = await runSeedRules(process.argv.slice(2), process.env, {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
  process.exitCode = code;
}
