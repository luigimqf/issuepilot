// Classificação de erros do Postgres. O Drizzle embrulha o erro do driver em `cause`.

type PgErrorLike = { code?: string; constraint_name?: string; constraint?: string };

function pgError(error: unknown): PgErrorLike | undefined {
  let current: unknown = error;
  for (let depth = 0; current && typeof current === "object" && depth < 3; depth++) {
    if (typeof (current as PgErrorLike).code === "string") return current as PgErrorLike;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Violação de unicidade (23505), opcionalmente de uma constraint/índice específico. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pg = pgError(error);
  if (pg?.code !== "23505") return false;
  return constraint === undefined || (pg.constraint_name ?? pg.constraint) === constraint;
}

/** Violação de chave estrangeira (23503). */
export function isForeignKeyViolation(error: unknown): boolean {
  return pgError(error)?.code === "23503";
}
