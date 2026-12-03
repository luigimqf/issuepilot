import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DbClient {
  db: Database;
  close(): Promise<void>;
}

/**
 * Cria a conexão com o banco. Apps nunca importam o Drizzle direto: usam o que este pacote exporta.
 * A feature 001 acrescenta `withTenant`, que será a única porta para dados de negócio.
 */
export function createDbClient(url: string, options: { max?: number } = {}): DbClient {
  const sql = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
  return {
    db: drizzle(sql, { schema }),
    close: () => sql.end(),
  };
}
