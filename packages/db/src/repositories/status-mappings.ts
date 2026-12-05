// Mapeamento de status (feature 002). Padrão do tenant (project_id nulo) e sobreposição por projeto.
// O mapeamento efetivo é resolvido no domínio (packages/domain); aqui só leitura e gravação por escopo.
import { eq, isNull, or } from "drizzle-orm";
import type { Tx } from "../client.js";
import { issueStateEnum } from "../schema/events.js";
import { projects } from "../schema/identity.js";
import { statusMappings } from "../schema/integrations.js";

export type StatusMappingRow = typeof statusMappings.$inferSelect;
export type IssueStateValue = StatusMappingRow["state"];

export interface StatusMappingValues {
  id: string;
  state: IssueStateValue;
  externalStatus: string | null;
  externalStatusName: string | null;
  labels: string[];
}

/** Linhas do padrão do tenant e, se informado, as sobreposições do projeto. */
export async function listStatusMappings(
  tx: Tx,
  projectId: string | null,
): Promise<StatusMappingRow[]> {
  const scope = projectId
    ? or(isNull(statusMappings.projectId), eq(statusMappings.projectId, projectId))
    : isNull(statusMappings.projectId);
  return tx.select().from(statusMappings).where(scope);
}

/** Todas as linhas do tenant da transação: padrão e sobreposições de todos os projetos. */
export async function listAllStatusMappings(tx: Tx): Promise<StatusMappingRow[]> {
  return tx.select().from(statusMappings);
}

export async function projectExists(tx: Tx, projectId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId));
  return rows.length > 0;
}

/** Substitui todas as linhas de um escopo (tenant ou projeto) pelas informadas. */
export async function replaceStatusMappings(
  tx: Tx,
  scope: { tenantId: string; projectId: string | null },
  mappings: StatusMappingValues[],
): Promise<void> {
  await tx
    .delete(statusMappings)
    .where(
      scope.projectId
        ? eq(statusMappings.projectId, scope.projectId)
        : isNull(statusMappings.projectId),
    );
  if (mappings.length === 0) return;
  await tx
    .insert(statusMappings)
    .values(mappings.map((m) => ({ ...m, tenantId: scope.tenantId, projectId: scope.projectId })));
}

/**
 * Mapeamento padrão de um tenant novo: só labels `ip:<estado>` para os 12 estados (contracts/modelo-de-dados.md
 * › Dados iniciais). Idempotente. Os ids vêm da aplicação (v7).
 */
export async function seedDefaultStatusMappings(
  tx: Tx,
  tenantId: string,
  newId: () => string,
): Promise<void> {
  await tx
    .insert(statusMappings)
    .values(
      issueStateEnum.enumValues.map((state) => ({
        id: newId(),
        tenantId,
        projectId: null,
        state,
        externalStatus: null,
        externalStatusName: null,
        labels: [`ip:${state}`],
      })),
    )
    .onConflictDoNothing();
}

/** Chave do projeto no issue tracker (nula se o projeto ainda não foi ligado ao Jira). */
export async function projectIssueTrackerKey(tx: Tx, projectId: string): Promise<string | null> {
  const [row] = await tx
    .select({ key: projects.issueTrackerProjectKey })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row?.key ?? null;
}
