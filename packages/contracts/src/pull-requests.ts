// Pull request, checkpoint 3 e revisão de terceiro (feature 014; ADR-0018). Espelha contracts/openapi.yaml
// (schemas PullRequest e PullRequestInput). Os textos são os da tabela "Textos da interface" da spec 014. Não
// depende de `issues.ts` nem de `feedback.ts` (que importam daqui).
import { z } from "zod";
import { gateReportLines, type GateRun } from "./gates.js";
import type { AcceptanceCriterion } from "./specs.js";

export const PULL_REQUEST_STATES = [
  "draft",
  "ready_for_review",
  "changes_requested",
  "approved",
  "merged",
  "closed",
] as const;
export const pullRequestStateSchema = z.enum(PULL_REQUEST_STATES);
export type PullRequestState = z.infer<typeof pullRequestStateSchema>;

export const PULL_REQUEST_LIMITS = { title: 256, body: 65_000, headBranch: 255 } as const;

export const pullRequestSchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  number: z.int(),
  url: z.url(),
  state: pullRequestStateSchema,
  headBranch: z.string(),
  baseBranch: z.string(),
  /** Revisão com mudanças pedidas que não virou feedback (P5, ou validação indisponível). */
  pendingReview: z.object({ login: z.string(), url: z.url() }).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PullRequest = z.infer<typeof pullRequestSchema>;

/** Corpo de POST /issues/{issueKey}/pull-request. */
export const pullRequestInputSchema = z.object({
  title: z.string().min(1).max(PULL_REQUEST_LIMITS.title),
  body: z.string().min(1).max(PULL_REQUEST_LIMITS.body),
  headBranch: z.string().min(1).max(PULL_REQUEST_LIMITS.headBranch),
});
export type PullRequestInput = z.infer<typeof pullRequestInputSchema>;

export const PR_MESSAGES = {
  opened: (url: string, key: string) =>
    `PR draft aberto: ${url}. Confira e rode /issue-pilot:approve --id ${key} para pedir revisão.`,
  openFailed: (reason: string, key: string) =>
    `Não foi possível abrir o PR: ${reason}. Tente de novo com /issue-pilot:pr --id ${key}.`,
  alreadyExists: (url: string) => `Esta tarefa já tem um PR: ${url}.`,
  readyForReview: "PR marcado como pronto para revisão.",
  readyFailed: (reason: string, key: string) =>
    `Não foi possível marcar o PR como pronto: ${reason}. Tente de novo com /issue-pilot:approve --id ${key}.`,
  /** Comentário no issue tracker quando um PR novo é aberto. */
  trackerComment: (url: string) => `PR aberto para revisão: ${url}`,
  /** Saída do `approve_checkpoint` no checkpoint 2: quem lê é o comando, que chama o `pr-writer`. */
  checkpoint2Approved: (key: string) =>
    `Checkpoint 2 de ${key} aprovado. Abra o PR com o pr-writer.`,
  approveFirst: (key: string) => `Aprove a implementação antes: /issue-pilot:approve --id ${key}.`,
  notInCheckpoint2: "O PR só pode ser aberto no checkpoint 2 (impl_review).",
  /** 409 do checkpoint 3 (P6). */
  unevaluatedCommits:
    "O PR tem commits que não passaram pelos quality gates. Rode /issue-pilot:feedback ou desfaça os commits.",
  /** 409 do checkpoint 2 (P7). */
  feedbackNotApplied: (key: string) =>
    `Há um feedback aceito que ainda não foi aplicado. Rode /issue-pilot:feedback --id ${key} --apply antes de aprovar.`,
  /** Motivos de `openFailed` e de `readyFailed`: entram no meio da frase, sem maiúscula nem ponto. */
  reasons: {
    wrongBranch: (branch: string) => `a branch ${branch} não é a que está aberta nesta pasta`,
    wrongCommit: (sha: string) => `o commit atual não é o que passou pelos quality gates (${sha})`,
    pushRejected: "o Git recusou o envio da branch",
    remoteHeadMismatch: "a branch no GitHub não está no commit que passou pelos quality gates",
    providerRefused: "o GitHub recusou a operação",
    titleWithoutKey: (key: string) => `o título precisa citar ${key}`,
  },
  // Avisos do /issue-pilot:status
  reviewerRuleConflict: (login: string, title: string, version: number) =>
    `O pedido do revisor ${login} conflita com a regra "${title}" (v${version}). Responda ao revisor no PR.`,
  reviewerDocumentConflict: (login: string, title: string, version: number) =>
    `O pedido do revisor ${login} conflita com o documento "${title}" (v${version}). Responda ao revisor no PR.`,
  reviewerScopeChange: (login: string, acs: readonly string[]) =>
    `O pedido do revisor ${login} muda os critérios de aceite ${acs.join(", ")}. Responda ao revisor no PR ou envie a mudança com /issue-pilot:feedback.`,
  /** Também o 409 de `implementing → quality_check` (P1). */
  reviewerDeltaPending: (login: string, key: string) =>
    `O pedido do revisor ${login} ainda não virou versão da spec. Rode /issue-pilot:dev --id ${key}.`,
  /** Próximo passo de `in_code_review` com o PR em `changes_requested` (2026-12-19). */
  changesRequestedNextStep: (url: string, key: string) =>
    `O revisor pediu mudanças no PR ${url}. Rode /issue-pilot:dev --id ${key} para atendê-las ou responda ao revisor no PR.`,
  /** 409 de `in_code_review → implementing` sem mudanças pedidas, e a recusa do `start_implementation`. */
  noChangesRequested: (key: string) =>
    `${key} está em revisão e o revisor não pediu mudanças. Aguarde a revisão do PR.`,
  pendingReview: (login: string, url: string) => `Há uma revisão nova de ${login} no PR: ${url}.`,
  closedOutsideReview: (url: string) =>
    `O PR ${url} foi fechado sem merge. A próxima aprovação do checkpoint 2 abre um PR novo.`,
  /** Próximo passo de `escalated` quando o PR foi fechado sem merge. */
  escalatedClosed: (key: string) =>
    `PR fechado sem merge. Rode /issue-pilot:dev --id ${key} para retomar; a aprovação abre um PR novo.`,
  /** Motivo gravado no evento da escalada. */
  closedUnmergedReason: "PR fechado sem merge",
  showLine: (url: string, state: PullRequestState) => `Pull request: ${url} (${state}).`,
  showNone: "Pull request: ainda não aberto.",
} as const;

/** O título do PR precisa citar a chave da tarefa (sem diferenciar maiúsculas; `PAG-42` não casa com `PAG-421`). */
export const titleHasIssueKey = (title: string, issueKey: string): boolean =>
  new RegExp(`(^|[^A-Z0-9])${issueKey}(?![0-9])`, "i").test(title);

/** Estados da tarefa em que o aviso do PR ainda diz algo ao dev. */
const NOTICE_STATES_FOR_CLOSED = ["implementing", "quality_check", "impl_review", "pr_draft", "needs_info"];

/** Avisos do `/issue-pilot:status` que vêm do PR: revisão que não virou feedback e PR fechado fora da revisão. */
export function pullRequestStatusNotices(input: {
  state: string;
  pullRequest: PullRequest | null;
}): string[] {
  const { pullRequest, state } = input;
  if (!pullRequest) return [];
  const notices: string[] = [];
  if (pullRequest.pendingReview && pullRequest.state !== "merged") {
    notices.push(
      PR_MESSAGES.pendingReview(pullRequest.pendingReview.login, pullRequest.pendingReview.url),
    );
  }
  if (pullRequest.state === "closed" && NOTICE_STATES_FOR_CLOSED.includes(state)) {
    notices.push(PR_MESSAGES.closedOutsideReview(pullRequest.url));
  }
  return notices;
}

/** Seções da descrição do PR, na ordem (as mesmas de `plugin/templates/pr.md.template`). */
export const PR_BODY_SECTIONS = ["Resumo", "Critérios de aceite", "Quality gates", "Tarefa"] as const;

/**
 * Descrição do PR (RF-023). O modelo escreve só o resumo; o checklist dos critérios de aceite (com a evidência
 * do `acceptance-verifier`), o relatório dos gates e o link da tarefa saem dos dados do servidor. Só
 * referências (`arquivo:linha`, nome do teste), nunca código.
 */
export function pullRequestBody(input: {
  summary: string;
  issueKey: string;
  issueTitle: string;
  issueUrl: string;
  specVersion: number;
  acceptanceCriteria: readonly AcceptanceCriterion[];
  /** Resultados que contaram na última iteração do ciclo. */
  gateRuns: readonly GateRun[];
}): string {
  const evidence = new Map<string, string>();
  for (const run of input.gateRuns) {
    if (run.agent !== "acceptance_verifier") continue;
    for (const finding of run.findings) {
      const found = finding.evidence?.trim();
      if (finding.acceptanceCriterion && found) evidence.set(finding.acceptanceCriterion, found);
    }
  }
  const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
  const criteria = input.acceptanceCriteria.map((criterion) => {
    const found = evidence.get(criterion.code);
    return found
      ? `- [x] ${criterion.code}: ${oneLine(criterion.text)} Evidência: ${found}`
      : `- [ ] ${criterion.code}: ${oneLine(criterion.text)} Sem evidência registrada.`;
  });
  const commit = input.gateRuns[0]?.commitSha.slice(0, 7);
  const [summary, criteriaTitle, gates, issue] = PR_BODY_SECTIONS;
  return [
    `## ${summary}`,
    "",
    input.summary.trim(),
    "",
    `## ${criteriaTitle}`,
    "",
    ...criteria,
    "",
    `## ${gates}`,
    "",
    ...(commit ? [`Commit avaliado: ${commit}`, ""] : []),
    "```",
    ...gateReportLines(input.gateRuns),
    "```",
    "",
    `## ${issue}`,
    "",
    `[${input.issueKey}: ${oneLine(input.issueTitle)}](${input.issueUrl})`,
    "",
    `Spec v${input.specVersion} em \`.issue-pilot/specs/${input.issueKey}/\`.`,
    "",
  ].join("\n");
}
