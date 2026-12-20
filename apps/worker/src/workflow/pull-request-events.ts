// Job `webhook.process` com uma entrega do GitHub sobre o PR de uma tarefa (feature 014; ADR-0018). A API já
// verificou a assinatura, achou o PR, gravou a entrega e normalizou o payload (só ids, o login do revisor e o
// link). Aqui se decide pelo estado atual da tarefa e do PR (`decidePullRequestEvent`, do domínio), com as duas
// linhas travadas: merge conclui a tarefa, fechamento sem merge a escala, aprovação e reabertura só mudam o PR.
// Mudanças pedidas com a tarefa em `in_code_review` viram um feedback de origem `reviewer` (D10): a revisão é
// lida no GitHub, o texto passa pela varredura de segredos e é julgado pelo motor do feedback (ADR-0014), fora
// de qualquer transação; a gravação confere o estado de novo. A tarefa não se move: quem a leva de volta a
// `implementing` é o dev, com o `/issue-pilot:dev` (2026-12-19). O texto do revisor é dado de alguém de fora
// do tenant: nunca vai para log nem para evento.
import {
  appendEvent,
  feedbacksRepo,
  integrationsRepo,
  issuesRepo,
  pullRequestsRepo,
  repositoriesRepo,
  specsRepo,
  webhookDeliveriesRepo,
  type DbClient,
  type FeedbackConflictJson,
  type IssueRow,
  type PullRequestRow,
  type Tx,
} from "@issue-pilot/db";
import {
  decidePullRequestEvent,
  decideReviewerFeedback,
  decideTransition,
  feedbackRelease,
  isFeedbackPendingApplication,
  redactSecrets,
  reviewFeedbackBody,
  type IssueSyncJobData,
  type PullRequestEvent,
  type PullRequestEventDecision,
  type RuleConflictJobData,
  type RuleConflictJobResult,
  type WebhookEventsJobData,
} from "@issue-pilot/domain";
import type { IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { isRecord, isUuid } from "./tracker.js";

export interface PullRequestEventsDeps {
  db: DbClient;
  providers: IntegrationProviders;
  enqueueIssueSync: (job: IssueSyncJobData) => Promise<void>;
  /** O motor do feedback (`checkFeedbackConflict`, de `@issue-pilot/rules`), ligado em `queues.ts`. */
  judgeFeedback: (data: RuleConflictJobData) => Promise<RuleConflictJobResult>;
  /** Falha ao enfileirar a sincronização (a varredura das tarefas `pending` cobre). */
  onEnqueueError?: (issueId: string, error: unknown) => void;
  /** O processamento falhou na última tentativa (a entrega fica `failed`). */
  onProcessingError?: (error: unknown) => void;
}

/** `failed`: a revisão não pôde ser lida ou validada em nenhuma tentativa. */
export type PullRequestEventsOutcome = "processed" | "ignored" | "failed" | "skipped";

const WEBHOOK_ACTOR = { actorType: "webhook", actorId: "github" } as const;

interface ReviewRef {
  id: string;
  login: string;
  url: string;
}

interface ParsedEvent {
  event: PullRequestEvent;
  repositoryExternalId: string;
  number: number;
  /** Só nos eventos de revisão. */
  review: ReviewRef | null;
}

const EVENT_TYPES: Record<string, PullRequestEvent["type"]> = {
  "pull_request.merged": "merged",
  "pull_request.closed": "closed",
  "pull_request.reopened": "reopened",
  "pull_request.review_approved": "review_approved",
  "pull_request.changes_requested": "changes_requested",
};

/** O evento normalizado pela API, conferido de novo (os dados do job vêm do Redis). */
function parseEvent(raw: unknown): ParsedEvent | null {
  if (!isRecord(raw) || !isRecord(raw.data)) return null;
  const type = typeof raw.type === "string" ? EVENT_TYPES[raw.type] : undefined;
  const { number, reviewId, reviewerLogin, reviewUrl, draft } = raw.data;
  if (!type || typeof raw.externalId !== "string" || raw.externalId === "") return null;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return null;
  const base = { repositoryExternalId: raw.externalId, number };
  if (type === "reopened") {
    return { ...base, event: { type, draft: draft === true }, review: null };
  }
  if (type === "merged" || type === "closed") return { ...base, event: { type }, review: null };
  if (
    typeof reviewId !== "string" ||
    !/^[0-9]+$/.test(reviewId) ||
    typeof reviewerLogin !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}(\[bot\])?$/.test(reviewerLogin) ||
    typeof reviewUrl !== "string" ||
    !/^https:\/\/\S+$/.test(reviewUrl)
  ) {
    return null;
  }
  return {
    ...base,
    event: { type },
    review: { id: reviewId, login: reviewerLogin, url: reviewUrl },
  };
}

interface Locked {
  issue: IssueRow;
  pullRequest: PullRequestRow;
  decision: PullRequestEventDecision;
}

/**
 * A tarefa tem um pedido aceito do revisor que ainda espera a versão da spec (a mesma conta da API, em
 * `pendingFeedbackApplications`). O do revisor não tem `ScopeChange` nem override: só o aceito é liberado.
 */
async function reviewerFeedbackPending(tx: Tx, issue: IssueRow): Promise<boolean> {
  const rows = (await feedbacksRepo.listUnappliedByIssue(tx, issue.id)).filter(
    (row) => row.source === "reviewer",
  );
  if (rows.length === 0) return false;
  const spec = (await specsRepo.currentVersionsByIssue(tx, [issue.id])).get(issue.id) ?? null;
  return rows.some((row) =>
    isFeedbackPendingApplication({
      release: feedbackRelease({ outcome: row.outcome, scopeChangeStatus: null }),
      checkpoint: row.checkpoint,
      resultingSpecVersion: row.resultingSpecVersion,
      createdAt: row.createdAt,
      currentSpecVersionCreatedAt: spec?.createdAt ?? null,
      issueState: issue.state,
    }),
  );
}

/** O PR e a tarefa dele, travados nesta ordem (a mesma da API), com a decisão para o estado de agora. */
async function lockAndDecide(tx: Tx, parsed: ParsedEvent): Promise<Locked | null> {
  const found = await pullRequestsRepo.findByExternalRepository(
    tx,
    "github",
    parsed.repositoryExternalId,
    parsed.number,
  );
  if (!found) return null;
  const issue = await issuesRepo.findById(tx, found.issueId, { lock: "update" });
  const pullRequest = await pullRequestsRepo.findByIssue(tx, found.issueId, { lock: "update" });
  // O PR da tarefa pode ter sido substituído por outro (PR fechado e um novo aberto).
  if (!issue || !pullRequest || pullRequest.number !== parsed.number) return null;
  const decision = decidePullRequestEvent({
    event: parsed.event,
    issueState: issue.state,
    pullRequestState: pullRequest.state,
    reviewerFeedbackPending:
      parsed.event.type === "changes_requested" && issue.state === "in_code_review"
        ? await reviewerFeedbackPending(tx, issue)
        : false,
  });
  return { issue, pullRequest, decision };
}

const reviewPayload = (pullRequest: PullRequestRow, review: ReviewRef, state: string) => ({
  pullRequestId: pullRequest.id,
  state,
  reviewerLogin: review.login,
  reviewUrl: review.url,
});

/**
 * Grava o que o evento muda sem precisar ler a revisão: o estado do PR, a revisão pendente (P5), o evento e a
 * transição do ator `webhook`. Devolve a tarefa que precisa de sincronização com o tracker, se houver.
 */
async function apply(
  tx: Tx,
  parsed: ParsedEvent,
  locked: Locked,
  options: { pendingReview?: boolean } = {},
): Promise<string | null> {
  const { issue, pullRequest, decision } = locked;
  const pending = decision.pendingReview || options.pendingReview === true;
  if (decision.pullRequestState) {
    await pullRequestsRepo.setState(
      tx,
      pullRequest.id,
      decision.pullRequestState,
      pending && parsed.review
        ? { pendingReview: { login: parsed.review.login, url: parsed.review.url } }
        : {},
    );
  }
  const base = {
    tenantId: issue.tenantId,
    ...WEBHOOK_ACTOR,
    projectId: issue.projectId,
    issueId: issue.id,
  };
  const { type } = parsed.event;
  if (type === "review_approved" || type === "changes_requested") {
    await appendEvent(tx, {
      ...base,
      eventType: "pull_request.review_submitted",
      payload: reviewPayload(
        pullRequest,
        parsed.review!,
        type === "review_approved" ? "approved" : "changes_requested",
      ),
    });
  } else {
    await appendEvent(tx, {
      ...base,
      eventType: `pull_request.${type}`,
      payload: { pullRequestId: pullRequest.id, number: pullRequest.number },
    });
  }
  if (!decision.transition) return null;
  const transition = decideTransition({
    from: issue.state,
    to: decision.transition.to,
    actor: { type: "webhook" },
  });
  if (!transition.ok) return null;
  const moved = await issuesRepo.applyTransition(tx, {
    issue,
    to: decision.transition.to,
    effects: transition.effects,
    actor: WEBHOOK_ACTOR,
    payload: {
      trigger: "pull_request",
      reason: decision.transition.reason,
      pullRequestId: pullRequest.id,
    },
  });
  return moved ? issue.id : null;
}

/** A revisão lida no GitHub, já como texto de feedback sem segredos. Vazio = o revisor não escreveu nada. */
async function readReview(
  deps: PullRequestEventsDeps,
  tenantId: string,
  pullRequest: PullRequestRow,
  review: ReviewRef,
): Promise<string> {
  const { integration, repository } = await deps.db.withTenant(tenantId, async (tx) => ({
    integration: await integrationsRepo.findIntegrationByProvider(tx, "github"),
    repository: await repositoriesRepo.findRepository(tx, pullRequest.repositoryId),
  }));
  if (!integration || integration.status === "disconnected" || !repository) {
    throw new Error("github_unavailable");
  }
  const git = deps.providers.git.create({ installationId: integration.externalAccountId });
  const read = await git.getReview(repository.fullName, pullRequest.number, review.id);
  return redactSecrets(reviewFeedbackBody({ body: read.body, comments: read.comments })).text;
}

type Verdict = Extract<RuleConflictJobResult, { status: "ok" }>;

const conflictRecords = (verdict: Verdict): FeedbackConflictJson[] => [
  ...verdict.conflicts.map((conflict) => ({
    source: "rule" as const,
    ruleVersionId: conflict.ruleVersionId,
    severity: conflict.severity,
    explanation: conflict.explanation,
  })),
  ...(verdict.documentConflicts ?? []).map((conflict) => ({
    source: "document" as const,
    documentId: conflict.documentId,
    documentVersionId: conflict.documentVersionId,
    severity: "blocker" as const,
    explanation: conflict.explanation,
  })),
];

/** O feedback do revisor, o evento dele e o PR em `changes_requested`. A tarefa fica em `in_code_review`. */
async function recordReviewerFeedback(
  tx: Tx,
  parsed: ParsedEvent,
  locked: Locked,
  text: string,
  verdict: Verdict,
): Promise<void> {
  const { issue, pullRequest } = locked;
  const review = parsed.review!;
  const conflicts = conflictRecords(verdict);
  const decision = decideReviewerFeedback({
    conflicts,
    scopeChange: verdict.scopeChange ?? {
      detected: false,
      affectedAcceptanceCriteria: [],
      explanation: null,
    },
  });
  const feedbackId = uuidv7();
  await feedbacksRepo.insertFeedback(tx, {
    id: feedbackId,
    tenantId: issue.tenantId,
    issueId: issue.id,
    // As regras e os trechos julgados são os que valem para o repositório do PR.
    repositoryId: pullRequest.repositoryId,
    checkpoint: "pull_request",
    source: "reviewer",
    authorUserId: null,
    reviewerLogin: review.login,
    body: text,
    outcome: decision.outcome,
    conflicts,
    scopeVerdict: decision.outcome === "scope_change" ? decision.scope : null,
    externalReviewId: review.id,
    externalReviewUrl: review.url,
  });
  const base = {
    tenantId: issue.tenantId,
    ...WEBHOOK_ACTOR,
    projectId: issue.projectId,
    issueId: issue.id,
  };
  const ruleVersionIds = verdict.conflicts.map((conflict) => conflict.ruleVersionId);
  await appendEvent(tx, {
    ...base,
    eventType: "feedback.submitted",
    ruleVersionIds,
    // Nunca o texto do revisor.
    payload: {
      feedbackId,
      checkpoint: "pull_request",
      outcome: decision.outcome,
      ruleVersionIds,
      documentVersionIds: (verdict.documentConflicts ?? []).map((c) => c.documentVersionId),
      affectedAcceptanceCriteria:
        decision.outcome === "scope_change" ? decision.scope.affectedAcceptanceCriteria : [],
      reviewerLogin: review.login,
      reviewUrl: review.url,
    },
  });
  await appendEvent(tx, {
    ...base,
    eventType: "pull_request.review_submitted",
    payload: { ...reviewPayload(pullRequest, review, "changes_requested"), feedbackId },
  });
  // Aceito ou recusado, a vez é do dev: o status avisa, e o `/issue-pilot:dev` leva a tarefa a `implementing`.
  await pullRequestsRepo.setState(tx, pullRequest.id, "changes_requested", { pendingReview: null });
}

interface EventResult {
  handled: boolean;
  syncIssueId: string | null;
}

const NOT_HANDLED: EventResult = { handled: false, syncIssueId: null };

async function processEvent(
  deps: PullRequestEventsDeps,
  tenantId: string,
  parsed: ParsedEvent,
  options: { lastAttempt: boolean },
): Promise<EventResult> {
  // O que não precisa da revisão é decidido e gravado numa transação só.
  type First =
    | { done: EventResult; review: null }
    | { done: null; review: { pullRequest: PullRequestRow; issueId: string } };
  const first = await deps.db.withTenant(tenantId, async (tx): Promise<First> => {
    const locked = await lockAndDecide(tx, parsed);
    if (!locked || !locked.decision.handled) return { done: NOT_HANDLED, review: null };
    if (!locked.decision.judgeReview) {
      const syncIssueId = await apply(tx, parsed, locked);
      return { done: { handled: true, syncIssueId }, review: null };
    }
    // O job refeito depois de gravar: a revisão já virou feedback.
    if (await feedbacksRepo.findByReview(tx, locked.issue.id, parsed.review!.id)) {
      return { done: { handled: true, syncIssueId: null }, review: null };
    }
    return { done: null, review: { pullRequest: locked.pullRequest, issueId: locked.issue.id } };
  });
  if (first.done) return first.done;
  const { pullRequest, issueId } = first.review;

  // Fora da transação: o GitHub e a IA.
  let text: string;
  let verdict: Verdict | null = null;
  try {
    text = await readReview(deps, tenantId, pullRequest, parsed.review!);
    if (text !== "") {
      const result = await deps.judgeFeedback({
        tenantId,
        issueId,
        repositoryId: pullRequest.repositoryId,
        subject: "feedback",
        text,
      });
      if (result.status !== "ok") throw new Error("feedback_judgment_unavailable");
      verdict = result;
    }
  } catch (error) {
    if (!options.lastAttempt) throw error;
    // Última tentativa: a revisão não se perde. Fica pendente no PR, com o aviso no status (P5), e o dev
    // decide se a envia como feedback.
    await deps.db.withTenant(tenantId, async (tx) => {
      const locked = await lockAndDecide(tx, parsed);
      if (locked?.decision.handled) await apply(tx, parsed, locked, { pendingReview: true });
    });
    throw new ReviewUnavailableError(error);
  }

  return deps.db.withTenant(tenantId, async (tx) => {
    // A tarefa ou o PR podem ter mudado enquanto a revisão era lida e julgada.
    const locked = await lockAndDecide(tx, parsed);
    if (!locked || !locked.decision.handled) return NOT_HANDLED;
    if (await feedbacksRepo.findByReview(tx, locked.issue.id, parsed.review!.id)) {
      return { handled: true, syncIssueId: null };
    }
    if (!locked.decision.judgeReview || verdict === null) {
      // Fora de `in_code_review`, outro pedido do revisor ainda pendente, ou revisão sem texto: nada a julgar.
      // A revisão fica pendente no PR.
      return {
        handled: true,
        syncIssueId: await apply(tx, parsed, locked, { pendingReview: true }),
      };
    }
    await recordReviewerFeedback(tx, parsed, locked, text, verdict);
    return { handled: true, syncIssueId: null };
  });
}

/** A revisão não pôde ser lida ou validada na última tentativa (a revisão pendente já foi gravada). */
class ReviewUnavailableError extends Error {
  constructor(readonly original: unknown) {
    super("review_unavailable");
    this.name = "ReviewUnavailableError";
  }
}

export async function processPullRequestEvents(
  deps: PullRequestEventsDeps,
  data: WebhookEventsJobData,
  options: { lastAttempt: boolean } = { lastAttempt: false },
): Promise<PullRequestEventsOutcome> {
  if (
    !isRecord(data) ||
    !isUuid(data.tenantId) ||
    !isUuid(data.deliveryRowId) ||
    !Array.isArray(data.events)
  ) {
    return "skipped";
  }
  const { tenantId, deliveryRowId } = data;
  const finish = (status: "processed" | "ignored" | "failed", error?: string) =>
    deps.db.withTenant(tenantId, (tx) =>
      webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
        status,
        ...(error ? { error } : {}),
      }),
    );

  let handled = 0;
  const toSync: string[] = [];
  try {
    for (const raw of data.events as unknown[]) {
      const parsed = parseEvent(raw);
      if (!parsed) continue;
      const result = await processEvent(deps, tenantId, parsed, options);
      if (result.handled) handled += 1;
      if (result.syncIssueId) toSync.push(result.syncIssueId);
    }
  } catch (error) {
    if (!options.lastAttempt) throw error;
    // O GitHub não reentrega sozinho o que recebeu 202: a entrega fica `failed` para quem opera ver.
    await finish("failed", "internal");
    deps.onProcessingError?.(error instanceof ReviewUnavailableError ? error.original : error);
    return "failed";
  }
  const outcome = handled > 0 ? "processed" : "ignored";
  await finish(outcome);

  // Depois do commit. Falha ao enfileirar não desfaz nada: a tarefa ficou `pending` e a varredura
  // `issues.sync.sweep` a reenfileira.
  for (const issueId of new Set(toSync)) {
    try {
      await deps.enqueueIssueSync({ tenantId, issueId });
    } catch (error) {
      deps.onEnqueueError?.(issueId, error);
    }
  }
  return outcome;
}
