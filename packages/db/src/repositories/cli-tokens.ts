// Tokens de CLI (feature 007). Toda função recebe a transação de `withTenant`. O token nunca é apagado:
// revogar é preencher `revoked_at`. A busca pelo hash, antes de o tenant ser conhecido, fica no `DbClient`.
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Tx } from "../client.js";
import { cliTokens } from "../schema/identity.js";

export type CliTokenRow = typeof cliTokens.$inferSelect;

export async function insertToken(
  tx: Tx,
  values: Pick<
    CliTokenRow,
    "id" | "tenantId" | "userId" | "tokenHash" | "label" | "pluginVersion" | "expiresAt"
  >,
): Promise<CliTokenRow> {
  const [row] = await tx.insert(cliTokens).values(values).returning();
  return row!;
}

export async function findById(tx: Tx, tokenId: string): Promise<CliTokenRow | null> {
  const [row] = await tx.select().from(cliTokens).where(eq(cliTokens.id, tokenId));
  return row ?? null;
}

/** Tokens não revogados e não vencidos do usuário, do mais recente para o mais antigo. */
export async function listActiveForUser(tx: Tx, userId: string, now: Date): Promise<CliTokenRow[]> {
  return tx
    .select()
    .from(cliTokens)
    .where(
      and(eq(cliTokens.userId, userId), isNull(cliTokens.revokedAt), gt(cliTokens.expiresAt, now)),
    )
    .orderBy(desc(cliTokens.createdAt), desc(cliTokens.id));
}

/** Revoga o token; nulo se não existe ou já estava revogado (a data da primeira revogação fica). */
export async function revoke(tx: Tx, tokenId: string, now: Date): Promise<CliTokenRow | null> {
  const [row] = await tx
    .update(cliTokens)
    .set({ revokedAt: now })
    .where(and(eq(cliTokens.id, tokenId), isNull(cliTokens.revokedAt)))
    .returning();
  return row ?? null;
}

/** Revoga todos os tokens ainda não revogados do usuário (desativação) e devolve os ids. */
export async function revokeAllForUser(tx: Tx, userId: string, now: Date): Promise<string[]> {
  const rows = await tx
    .update(cliTokens)
    .set({ revokedAt: now })
    .where(and(eq(cliTokens.userId, userId), isNull(cliTokens.revokedAt)))
    .returning({ id: cliTokens.id });
  return rows.map((row) => row.id);
}

/** Renovação no uso. Token revogado não muda. */
export async function touch(
  tx: Tx,
  tokenId: string,
  values: { lastUsedAt: Date; expiresAt: Date },
): Promise<void> {
  await tx
    .update(cliTokens)
    .set(values)
    .where(and(eq(cliTokens.id, tokenId), isNull(cliTokens.revokedAt)));
}
