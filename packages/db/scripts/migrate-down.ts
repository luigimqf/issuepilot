// pnpm db:migrate:down — reverte a última migração aplicada (o drizzle-kit não tem "down").
// Roda migrations/down/<tag>.sql com o papel migrator e remove o registro da migração.
// Destrutivo: fora do ambiente local, só com aprovação humana (AGENTS.md › Nunca).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

const rootEnv = resolve(import.meta.dirname, "../../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const url = process.env.DATABASE_MIGRATOR_URL;
if (!url) throw new Error("Variável DATABASE_MIGRATOR_URL não definida (veja .env.example).");

type Journal = { entries: Array<{ tag: string; when: number }> };
const migrationsDir = resolve(import.meta.dirname, "../migrations");
const journal = JSON.parse(
  readFileSync(resolve(migrationsDir, "meta/_journal.json"), "utf8"),
) as Journal;

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const [last] = await sql`
    select id, created_at::bigint as created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`;
  if (!last) {
    console.log("Nenhuma migração aplicada.");
  } else {
    const entry = journal.entries.find((e) => e.when === Number(last.created_at));
    if (!entry)
      throw new Error(`Migração aplicada (${last.created_at}) não está no _journal.json.`);
    const downFile = resolve(migrationsDir, "down", `${entry.tag}.sql`);
    if (!existsSync(downFile))
      throw new Error(`Sem reversão para ${entry.tag} (esperado ${downFile}).`);
    await sql.begin(async (tx) => {
      await tx.unsafe(readFileSync(downFile, "utf8"));
      await tx`delete from drizzle.__drizzle_migrations where id = ${last.id}`;
    });
    console.log(`Migração ${entry.tag} revertida.`);
  }
} finally {
  await sql.end();
}
