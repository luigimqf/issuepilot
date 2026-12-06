// Perfil técnico próprio do repositório (feature 004, adendo de 2026-12-06): uma linha por repositório, criada
// no primeiro salvamento e apagada ao voltar para o perfil do projeto. Toda função recebe a transação de
// `withTenant`: o RLS garante o tenant.
import { asc, eq, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { repositoryProfiles } from "../schema/profiles.js";
import { repositories } from "../schema/projects.js";

export type RepositoryProfileRow = typeof repositoryProfiles.$inferSelect;

export interface RepositoryProfileValues {
  /** Usado só se a linha ainda não existe. */
  id: string;
  tenantId: string;
  repositoryId: string;
  stack: string | null;
  testCommand: string | null;
  lintCommand: string | null;
  typecheckCommand: string | null;
  buildCommand: string | null;
}

export async function findRepositoryProfile(
  tx: Tx,
  repositoryId: string,
): Promise<RepositoryProfileRow | null> {
  const [row] = await tx
    .select()
    .from(repositoryProfiles)
    .where(eq(repositoryProfiles.repositoryId, repositoryId));
  return row ?? null;
}

/** Perfis próprios dos repositórios de um projeto (os repositórios sem perfil próprio ficam de fora). */
export async function listByProject(tx: Tx, projectId: string): Promise<RepositoryProfileRow[]> {
  const rows = await tx
    .select({ profile: repositoryProfiles })
    .from(repositoryProfiles)
    .innerJoin(repositories, eq(repositories.id, repositoryProfiles.repositoryId))
    .where(eq(repositories.projectId, projectId))
    .orderBy(asc(repositories.fullName));
  return rows.map((row) => row.profile);
}

/** Cria o perfil próprio do repositório ou substitui todos os campos do que já existe. */
export async function upsertRepositoryProfile(
  tx: Tx,
  values: RepositoryProfileValues,
): Promise<RepositoryProfileRow> {
  const { id: _id, tenantId: _tenantId, repositoryId: _repositoryId, ...fields } = values;
  const [row] = await tx
    .insert(repositoryProfiles)
    .values(values)
    .onConflictDoUpdate({
      target: [repositoryProfiles.tenantId, repositoryProfiles.repositoryId],
      set: { ...fields, updatedAt: sql`now()` },
    })
    .returning();
  return row!;
}

/** Devolve se havia perfil próprio. */
export async function deleteRepositoryProfile(tx: Tx, repositoryId: string): Promise<boolean> {
  const rows = await tx
    .delete(repositoryProfiles)
    .where(eq(repositoryProfiles.repositoryId, repositoryId))
    .returning({ id: repositoryProfiles.id });
  return rows.length > 0;
}
