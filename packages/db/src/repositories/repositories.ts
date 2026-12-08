// Repositórios vinculados a projetos (feature 003). Toda função recebe a transação de `withTenant`.
import { eq, and, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { projects } from "../schema/identity.js";
import { repositories } from "../schema/projects.js";

export type RepositoryRow = typeof repositories.$inferSelect;
export type RepositoryProvider = RepositoryRow["provider"];
export type ClaudeMdStatusValue = RepositoryRow["claudeMdStatus"];

export async function insertRepository(
  tx: Tx,
  values: Pick<
    RepositoryRow,
    "id" | "tenantId" | "projectId" | "provider" | "externalId" | "fullName" | "defaultBranch"
  > &
    Partial<
      Pick<
        RepositoryRow,
        "claudeMdStatus" | "claudeMdCommitSha" | "claudeMdMissingSections" | "claudeMdCheckedAt"
      >
    >,
): Promise<RepositoryRow> {
  const [row] = await tx.insert(repositories).values(values).returning();
  return row!;
}

/**
 * O repositório, ou nulo. `lock` trava a linha até o fim da transação: `update` no desvínculo, `share` em quem
 * grava algo que depende de o repositório continuar existindo (regra de escopo `repository`).
 */
export async function findRepository(
  tx: Tx,
  repositoryId: string,
  options: { lock?: "update" | "share" } = {},
): Promise<RepositoryRow | null> {
  const query = tx.select().from(repositories).where(eq(repositories.id, repositoryId));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  return row ?? null;
}

export async function listByProject(tx: Tx, projectId: string): Promise<RepositoryRow[]> {
  return tx
    .select()
    .from(repositories)
    .where(eq(repositories.projectId, projectId))
    .orderBy(repositories.fullName);
}

/** Repositório já vinculado no tenant, com o nome do projeto (mensagem do 409). */
export async function findByExternalId(
  tx: Tx,
  provider: RepositoryProvider,
  externalId: string,
): Promise<(RepositoryRow & { projectName: string }) | null> {
  const [row] = await tx
    .select({ repository: repositories, projectName: projects.name })
    .from(repositories)
    .innerJoin(
      projects,
      and(eq(projects.tenantId, repositories.tenantId), eq(projects.id, repositories.projectId)),
    )
    .where(and(eq(repositories.provider, provider), eq(repositories.externalId, externalId)));
  return row ? { ...row.repository, projectName: row.projectName } : null;
}

/** Repositório pelo `dono/nome` (corrida no único de `full_name`), com o nome do projeto. */
export async function findByFullName(
  tx: Tx,
  fullName: string,
): Promise<(RepositoryRow & { projectName: string }) | null> {
  const [row] = await tx
    .select({ repository: repositories, projectName: projects.name })
    .from(repositories)
    .innerJoin(
      projects,
      and(eq(projects.tenantId, repositories.tenantId), eq(projects.id, repositories.projectId)),
    )
    .where(eq(repositories.fullName, fullName));
  return row ? { ...row.repository, projectName: row.projectName } : null;
}

/**
 * Repositório vinculado pelo provedor e por `dono/nome`, sem diferenciar maiúsculas (o remote do Git do dev
 * pode ter outra grafia), com o nome do projeto. Feature 007, `GET /repositories/resolve`.
 */
export async function findLinkedByFullName(
  tx: Tx,
  provider: RepositoryProvider,
  fullName: string,
): Promise<(RepositoryRow & { projectName: string }) | null> {
  const [row] = await tx
    .select({ repository: repositories, projectName: projects.name })
    .from(repositories)
    .innerJoin(
      projects,
      and(eq(projects.tenantId, repositories.tenantId), eq(projects.id, repositories.projectId)),
    )
    .where(
      and(
        eq(repositories.provider, provider),
        sql`lower(${repositories.fullName}) = lower(${fullName})`,
      ),
    )
    .orderBy(repositories.id)
    .limit(1);
  return row ? { ...row.repository, projectName: row.projectName } : null;
}

/** Projeto de cada repositório vinculado, por id externo (listagem do GitHub: `linkedProjectId`). */
export async function listLinkedProjects(
  tx: Tx,
  provider: RepositoryProvider,
): Promise<Map<string, string>> {
  const rows = await tx
    .select({ externalId: repositories.externalId, projectId: repositories.projectId })
    .from(repositories)
    .where(eq(repositories.provider, provider));
  return new Map(rows.map((r) => [r.externalId, r.projectId]));
}

export async function deleteRepository(tx: Tx, repositoryId: string): Promise<boolean> {
  const deleted = await tx
    .delete(repositories)
    .where(eq(repositories.id, repositoryId))
    .returning({ id: repositories.id });
  return deleted.length > 0;
}

export interface ClaudeMdCheckValues {
  status: ClaudeMdStatusValue;
  missingSections: string[];
  commitSha: string;
  checkedAt: Date;
  /** O push traz o branch padrão e o nome atuais (repositório renomeado, branch trocado). */
  defaultBranch?: string;
  fullName?: string;
}

export async function saveClaudeMdCheck(
  tx: Tx,
  repositoryId: string,
  values: ClaudeMdCheckValues,
): Promise<RepositoryRow | null> {
  const [row] = await tx
    .update(repositories)
    .set({
      claudeMdStatus: values.status,
      claudeMdMissingSections: values.missingSections,
      claudeMdCommitSha: values.commitSha,
      claudeMdCheckedAt: values.checkedAt,
      ...(values.defaultBranch ? { defaultBranch: values.defaultBranch } : {}),
      ...(values.fullName ? { fullName: values.fullName } : {}),
      updatedAt: new Date(),
    })
    .where(eq(repositories.id, repositoryId))
    .returning();
  return row ?? null;
}
