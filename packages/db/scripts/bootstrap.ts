// pnpm db:bootstrap — cria/atualiza os papéis do banco (bootstrap/roles.sql). Idempotente.
// Conecta com DATABASE_ADMIN_URL (superusuário local ou usuário master do RDS).
// As senhas de app_user e migrator vêm de DATABASE_URL e DATABASE_MIGRATOR_URL; nunca são impressas.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

const rootEnv = resolve(import.meta.dirname, "../../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

function passwordFor(envName: string, expectedUser: string): string {
  const url = new URL(requiredEnv(envName));
  const user = decodeURIComponent(url.username);
  if (user !== expectedUser) {
    throw new Error(`${envName} deve usar o papel "${expectedUser}", não "${user}".`);
  }
  const password = decodeURIComponent(url.password);
  if (!password) throw new Error(`${envName} precisa de senha.`);
  return password;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

const appPassword = passwordFor("DATABASE_URL", "app_user");
const migratorPassword = passwordFor("DATABASE_MIGRATOR_URL", "migrator");
const rolesSql = readFileSync(resolve(import.meta.dirname, "../bootstrap/roles.sql"), "utf8");

const sql = postgres(requiredEnv("DATABASE_ADMIN_URL"), { max: 1, onnotice: () => {} });
try {
  await sql.unsafe(rolesSql);
  await sql.unsafe(`ALTER ROLE app_user WITH PASSWORD ${quoteLiteral(appPassword)}`);
  await sql.unsafe(`ALTER ROLE migrator WITH PASSWORD ${quoteLiteral(migratorPassword)}`);
  console.log("Papéis do banco prontos: migrator, app_user, platform_admin.");
} finally {
  await sql.end();
}
