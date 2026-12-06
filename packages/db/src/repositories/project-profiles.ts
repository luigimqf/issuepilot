// Perfil do projeto (feature 004): uma linha por projeto, criada no primeiro salvamento. Toda função recebe a
// transação de `withTenant`: o RLS garante o tenant.
import { eq, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { projectProfiles } from "../schema/profiles.js";

export type ProjectProfileRow = typeof projectProfiles.$inferSelect;

export interface ProjectProfileValues {
  /** Usado só se a linha ainda não existe. */
  id: string;
  tenantId: string;
  projectId: string;
  stack: string | null;
  testCommand: string | null;
  lintCommand: string | null;
  typecheckCommand: string | null;
  buildCommand: string | null;
  branchConvention: string | null;
  commitConvention: string | null;
  prConvention: string | null;
}

export async function findProjectProfile(
  tx: Tx,
  projectId: string,
): Promise<ProjectProfileRow | null> {
  const [row] = await tx
    .select()
    .from(projectProfiles)
    .where(eq(projectProfiles.projectId, projectId));
  return row ?? null;
}

/** Cria o perfil do projeto ou substitui todos os campos do que já existe. */
export async function upsertProjectProfile(
  tx: Tx,
  values: ProjectProfileValues,
): Promise<ProjectProfileRow> {
  const { id: _id, tenantId: _tenantId, projectId: _projectId, ...fields } = values;
  const [row] = await tx
    .insert(projectProfiles)
    .values(values)
    .onConflictDoUpdate({
      target: [projectProfiles.tenantId, projectProfiles.projectId],
      set: { ...fields, updatedAt: sql`now()` },
    })
    .returning();
  return row!;
}
