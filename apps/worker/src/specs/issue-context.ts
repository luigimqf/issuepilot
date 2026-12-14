// Job `issue.context` (feature 011; ADR-0014): relê a tarefa no issue tracker para o contexto da spec. A API
// não lê o Jira nem guarda a descrição (ADR-0013): ela enfileira este job e espera o resultado.
// Só lê: descrição e comentários mais recentes, cortados nos limites e com os segredos redigidos antes de
// saírem do worker. Não grava nada, e o conteúdo (dado do tenant) nunca vai para log nem para evento.
import { integrationsRepo, issuesRepo } from "@issue-pilot/db";
import {
  ISSUE_CONTEXT_LIMITS,
  isSpecWaitJobExpired,
  redactSecrets,
  type IssueContextJobData,
  type IssueContextJobResult,
} from "@issue-pilot/domain";
import { isIntegrationError } from "@issue-pilot/integrations";
import {
  isRecord,
  isUuid,
  openIssueTracker,
  TrackerUnavailableError,
  type TrackerDeps,
} from "../workflow/tracker.js";

export type IssueContextDeps = TrackerDeps;

export async function processIssueContext(
  deps: IssueContextDeps,
  data: IssueContextJobData,
): Promise<IssueContextJobResult> {
  if (!isRecord(data) || !isUuid(data.tenantId) || !isUuid(data.issueId)) {
    return { status: "not_found" };
  }
  // Ninguém espera mais (a API já respondeu 503): não lê o Jira. O resultado não é lido por ninguém.
  const now = (deps.now?.() ?? new Date()).getTime();
  if (isSpecWaitJobExpired(data, now)) return { status: "tracker_unavailable" };
  const { tenantId, issueId } = data;
  const context = await deps.db.withTenant(tenantId, async (tx) => {
    const issue = await issuesRepo.findById(tx, issueId);
    if (!issue) return null;
    return { issue, integration: await integrationsRepo.findIntegrationByProvider(tx, "jira") };
  });
  if (!context) return { status: "not_found" };

  try {
    const tracker = await openIssueTracker(deps, tenantId, context.integration);
    const key = context.issue.externalKey;
    const issue = await tracker.getIssue(key);
    const comments = await tracker.listComments(key, { limit: ISSUE_CONTEXT_LIMITS.comments });
    return {
      status: "ok",
      description: redactSecrets(issue.description).text,
      comments: comments.slice(0, ISSUE_CONTEXT_LIMITS.comments).map((comment) => ({
        author: comment.author,
        // Redige o texto inteiro e só depois corta: um segredo que atravessa o limite perderia o fim (o
        // `-----END …-----` de uma chave PEM, os últimos caracteres de um token) e a varredura não o
        // reconheceria no trecho cortado.
        body: redactSecrets(comment.body).text.slice(0, ISSUE_CONTEXT_LIMITS.commentBody),
        createdAt: comment.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    if (isIntegrationError(error)) {
      return { status: error.code === "not_found" ? "not_found" : "tracker_unavailable" };
    }
    if (error instanceof TrackerUnavailableError) return { status: "tracker_unavailable" };
    throw error;
  }
}
