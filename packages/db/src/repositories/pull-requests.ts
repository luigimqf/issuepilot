// Pull request da tarefa (feature 014; ADR-0018). Toda função recebe a transação de `withTenant`. Um PR por
// tarefa: abrir de novo (PR anterior fechado) substitui os dados na mesma linha. A linha nunca é apagada.
import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { repositories } from "../schema/projects.js";
import { pullRequests } from "../schema/pull-requests.js";

export type PullRequestRow = typeof pullRequests.$inferSelect;
export type PullRequestStateValue = PullRequestRow["state"];

export type PullRequestSave = Pick<
  PullRequestRow,
  | "id"
  | "tenantId"
  | "issueId"
  | "repositoryId"
  | "externalId"
  | "number"
  | "url"
  | "headBranch"
  | "baseBranch"
>;

/**
 * Grava o PR da tarefa como `draft`: a abertura, o reaproveitamento (o mesmo PR volta a draft) e a troca por
 * um PR novo quando o anterior foi fechado. Limpa a revisão pendente.
 */
export async function saveForIssue(tx: Tx, values: PullRequestSave): Promise<PullRequestRow> {
  const [row] = await tx
    .insert(pullRequests)
    .values({ ...values, state: "draft" })
    .onConflictDoUpdate({
      target: [pullRequests.tenantId, pullRequests.issueId],
      set: {
        repositoryId: values.repositoryId,
        externalId: values.externalId,
        number: values.number,
        url: values.url,
        headBranch: values.headBranch,
        baseBranch: values.baseBranch,
        state: "draft",
        pendingReviewLogin: null,
        pendingReviewUrl: null,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return row!;
}

/** PR da tarefa. Com `lock: "update"`, a linha fica travada até o fim da transação. */
export async function findByIssue(
  tx: Tx,
  issueId: string,
  options: { lock?: "update" } = {},
): Promise<PullRequestRow | null> {
  const query = tx.select().from(pullRequests).where(eq(pullRequests.issueId, issueId));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  return row ?? null;
}

/**
 * PR pelo repositório do fornecedor e pelo número: é o que a entrega do webhook traz. Nulo se o repositório não
 * está vinculado ou o PR não é de uma tarefa.
 */
export async function findByExternalRepository(
  tx: Tx,
  provider: (typeof repositories.$inferSelect)["provider"],
  repositoryExternalId: string,
  number: number,
): Promise<PullRequestRow | null> {
  const [row] = await tx
    .select({ pullRequest: pullRequests })
    .from(pullRequests)
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .where(
      and(
        eq(repositories.provider, provider),
        eq(repositories.externalId, repositoryExternalId),
        eq(pullRequests.number, number),
      ),
    );
  return row?.pullRequest ?? null;
}

/**
 * Muda o estado do PR. `pendingReview` ausente = a revisão pendente fica como está; `null` a limpa; com valor,
 * grava a revisão com mudanças pedidas que não virou feedback (spec 014, P5).
 */
export async function setState(
  tx: Tx,
  id: string,
  state: PullRequestStateValue,
  options: { pendingReview?: { login: string; url: string } | null } = {},
): Promise<PullRequestRow | null> {
  const [row] = await tx
    .update(pullRequests)
    .set({
      state,
      updatedAt: sql`now()`,
      ...("pendingReview" in options
        ? {
            pendingReviewLogin: options.pendingReview?.login ?? null,
            pendingReviewUrl: options.pendingReview?.url ?? null,
          }
        : {}),
    })
    .where(eq(pullRequests.id, id))
    .returning();
  return row ?? null;
}
