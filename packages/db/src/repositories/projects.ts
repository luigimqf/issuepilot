// Projetos (feature 003; a tabela nasceu na 001). Toda função recebe a transação de `withTenant`: o RLS garante
// o tenant. Os repositórios vinculados vêm junto (a tela e a API devolvem o projeto com eles).
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../client.js";
import { projects } from "../schema/identity.js";
import { repositories } from "../schema/projects.js";

export type ProjectRow = typeof projects.$inferSelect;
export type RepositoryRow = typeof repositories.$inferSelect;
export type ProjectWithRepositories = ProjectRow & { repositories: RepositoryRow[] };

export async function insertProject(
  tx: Tx,
  values: {
    id: string;
    tenantId: string;
    name: string;
    issueTrackerProjectKey?: string | null;
    createdAt?: Date;
  },
): Promise<ProjectRow> {
  const [row] = await tx.insert(projects).values(values).returning();
  return row!;
}

async function withRepositories(tx: Tx, rows: ProjectRow[]): Promise<ProjectWithRepositories[]> {
  if (rows.length === 0) return [];
  const repos = await tx
    .select()
    .from(repositories)
    .where(
      inArray(
        repositories.projectId,
        rows.map((p) => p.id),
      ),
    )
    .orderBy(asc(repositories.fullName));
  return rows.map((p) => ({ ...p, repositories: repos.filter((r) => r.projectId === p.id) }));
}

export interface ListProjectsOptions {
  /** `null` = todos os projetos do tenant; senão só esses ids (acesso por projeto). */
  projectIds: string[] | null;
  includeArchived: boolean;
  page: number;
  pageSize: number;
}

/** Em ordem de nome (sem diferenciar maiúsculas), com o total para a paginação. */
export async function listProjects(
  tx: Tx,
  options: ListProjectsOptions,
): Promise<{ rows: ProjectWithRepositories[]; total: number }> {
  if (options.projectIds?.length === 0) return { rows: [], total: 0 };
  const filters: SQL[] = [];
  if (options.projectIds) filters.push(inArray(projects.id, options.projectIds));
  if (!options.includeArchived) filters.push(isNull(projects.archivedAt));
  const where = filters.length > 0 ? and(...filters) : undefined;
  const [totalRow] = await tx.select({ total: count() }).from(projects).where(where);
  const rows = await tx
    .select()
    .from(projects)
    .where(where)
    .orderBy(asc(sql`lower(${projects.name})`), asc(projects.id))
    .limit(options.pageSize)
    .offset((options.page - 1) * options.pageSize);
  return { rows: await withRepositories(tx, rows), total: totalRow?.total ?? 0 };
}

export async function findProject(
  tx: Tx,
  projectId: string,
): Promise<ProjectWithRepositories | null> {
  const [row] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!row) return null;
  const [project] = await withRepositories(tx, [row]);
  return project!;
}

/** Inclui arquivados (o nome continua ocupado). */
export async function findProjectByName(tx: Tx, name: string): Promise<ProjectRow | null> {
  const [row] = await tx.select().from(projects).where(eq(projects.name, name));
  return row ?? null;
}

/** Inclui arquivados (a chave continua ocupada). */
export async function findProjectByKey(tx: Tx, key: string): Promise<ProjectRow | null> {
  const [row] = await tx.select().from(projects).where(eq(projects.issueTrackerProjectKey, key));
  return row ?? null;
}

export type ProjectPatch = Partial<
  Pick<ProjectRow, "name" | "issueTrackerProjectKey" | "archivedAt">
>;

/** `null` se o projeto não existe no tenant da transação. */
export async function updateProject(
  tx: Tx,
  projectId: string,
  patch: ProjectPatch,
): Promise<ProjectRow | null> {
  const [row] = await tx
    .update(projects)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(projects.id, projectId))
    .returning();
  return row ?? null;
}
