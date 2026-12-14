// Acesso a uma tarefa pela chave e a forma como ela é devolvida (features 009 a 011). Usado pelos módulos
// `workflow` e `specs`: a tarefa só existe para quem tem algum papel no projeto dela (senão, 404), e as
// ações da pipeline exigem `pipeline.execute` naquele projeto (senão, 403).
import { ISSUE_INTAKE_MESSAGES, type Issue } from "@issue-pilot/contracts";
import { identityRepo, issuesRepo, specsRepo, type IssueRow, type Tx } from "@issue-pilot/db";
import { can, type EffectivePermission } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { toUser } from "../identity/mappers.js";
import { toIssue } from "./mappers.js";

/** Projetos que o usuário enxerga: `null` = todos (alguma atribuição no tenant inteiro). */
export function visibleProjectIds(permissions: readonly EffectivePermission[]): string[] | null {
  if (permissions.some((permission) => permission.projectId === null)) return null;
  return [...new Set(permissions.map((permission) => permission.projectId!))];
}

/** A tarefa pela chave, se estiver num projeto que o usuário enxerga; senão, 404 "Tarefa não encontrada.". */
export async function findVisibleIssue(
  tx: Tx,
  auth: UserAuth,
  issueKey: string,
): Promise<IssueRow> {
  const issue = await issuesRepo.findVisibleByKey(
    tx,
    issueKey,
    visibleProjectIds(auth.permissions),
  );
  if (!issue) throw ApiError.notFound(ISSUE_INTAKE_MESSAGES.notFound);
  return issue;
}

/**
 * A tarefa pela chave, com `pipeline.execute` no projeto dela. Tarefa inexistente ou de projeto que o usuário
 * não enxerga → 404; projeto visível sem a permissão → 403.
 */
export async function findExecutableIssue(
  tx: Tx,
  auth: UserAuth,
  issueKey: string,
): Promise<IssueRow> {
  const issue = await findVisibleIssue(tx, auth, issueKey);
  if (!can(auth.permissions, "pipeline.execute", issue.projectId)) throw ApiError.forbidden();
  return issue;
}

/** `Issue` do contrato, com o responsável e a comparação com a versão atual da spec. */
export async function presentIssue(tx: Tx, issue: IssueRow): Promise<Issue> {
  const assignee = issue.assigneeUserId
    ? await identityRepo.findUserById(tx, issue.assigneeUserId)
    : null;
  const spec = (await specsRepo.currentVersionsByIssue(tx, [issue.id])).get(issue.id) ?? null;
  return toIssue(issue, assignee ? toUser(assignee) : null, spec);
}
