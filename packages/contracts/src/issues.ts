// Tarefas da pipeline (feature 009): transições pela máquina de estados e comentários no issue tracker.
// Espelha contracts/openapi.yaml (schemas Issue e os corpos de /issues/{issueKey}/transitions e /comments).
import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";
import { healthCheckSchema } from "./config-health.js";
import { userSchema } from "./identity.js";
import { ISSUE_STATES, issueStateSchema, type IssueState } from "./integrations.js";
import { ISSUE_TYPE_LABELS, ISSUE_TYPES, issueTypeSchema } from "./issue-templates.js";
import { feedbackSchema } from "./feedback.js";
import { GATE_LIMITS, gateAgentSchema, gateRunSchema } from "./gates.js";
import { PR_MESSAGES, pullRequestSchema } from "./pull-requests.js";
import { acceptanceCriterionSchema, CHECKPOINTS, specSchema } from "./specs.js";

/** Chave da tarefa no tracker (parâmetro `IssueKey`), a mesma usada em `--id`. */
export const ISSUE_KEY_PATTERN = "^[A-Z][A-Z0-9_]+-[0-9]+$";
export const issueKeySchema = z.string().regex(new RegExp(ISSUE_KEY_PATTERN));

export const EXTERNAL_SYNC_STATUSES = ["synced", "pending", "failed"] as const;
export const externalSyncStatusSchema = z.enum(EXTERNAL_SYNC_STATUSES);
export type ExternalSyncStatus = z.infer<typeof externalSyncStatusSchema>;

export const ISSUE_LIMITS = { transitionReason: 2000, commentBody: 20000 } as const;

/** Textos da spec 009 (transições). `from` e `to` são os nomes técnicos dos estados. */
export const WORKFLOW_MESSAGES = {
  invalidTransition: (from: string, to: string) => `Não é possível passar de ${from} para ${to}.`,
  actorNotAllowed: "Você não pode fazer esta transição.",
  issueNotFound: "Tarefa não encontrada.",
  commentQueueUnavailable:
    "Não foi possível enfileirar o comentário agora. Tente de novo em instantes.",
} as const;

/** Resultado da última validação da Definition of Ready (feature 010). */
export const DOR_RESULTS = ["passed", "missing_fields", "no_template"] as const;
export const dorResultSchema = z.enum(DOR_RESULTS);
export type DorResult = z.infer<typeof dorResultSchema>;

export const issueSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  projectId: z.uuid(),
  title: z.string(),
  type: issueTypeSchema,
  priority: z.string().nullable().optional(),
  state: issueStateSchema,
  stateChangedAt: z.iso.datetime().optional(),
  assignee: userSchema.nullable().optional(),
  dorResult: dorResultSchema.nullable().optional(),
  dorMissingFields: z.array(z.string()).optional(),
  externalUrl: z.url(),
  externalSyncStatus: externalSyncStatusSchema.optional(),
  externallyUpdatedSinceSpec: z.boolean().optional(),
  gateIteration: z.int().optional(),
  branchName: z.string().nullable().optional(),
});
export type Issue = z.infer<typeof issueSchema>;

export const issueTransitionInputSchema = z
  .object({
    to: issueStateSchema,
    reason: z.string().max(ISSUE_LIMITS.transitionReason).optional(),
    /** Só com `to: implementing` (feature 013): o repositório local e a branch dedicada. */
    repositoryId: z.uuid().optional(),
    branchName: z.string().min(1).max(GATE_LIMITS.branchName).optional(),
  })
  .superRefine((input, ctx) => {
    for (const field of ["repositoryId", "branchName"] as const) {
      if (input.to === "implementing" && input[field] === undefined) {
        ctx.addIssue({ code: "custom", path: [field], message: "Obrigatório para implementing." });
      } else if (input.to !== "implementing" && input[field] !== undefined) {
        ctx.addIssue({ code: "custom", path: [field], message: "Só vale para implementing." });
      }
    }
  });
export type IssueTransitionInput = z.infer<typeof issueTransitionInputSchema>;

export const issueCommentInputSchema = z.object({
  body: z.string().min(1).max(ISSUE_LIMITS.commentBody),
});
export type IssueCommentInput = z.infer<typeof issueCommentInputSchema>;

// ── Feature 010: entrada na pipeline, Definition of Ready e consulta ──

/** O que aconteceu com a importação sob demanda do `GET /issues?assignee=me` (ADR-0013). */
export const ISSUE_LIST_SYNC_STATUSES = [
  "ok",
  "skipped",
  "account_not_linked",
  "tracker_unavailable",
  "timeout",
] as const;
export const issueListSyncSchema = z.object({ status: z.enum(ISSUE_LIST_SYNC_STATUSES) });
export type IssueListSync = z.infer<typeof issueListSyncSchema>;
export type IssueListSyncStatus = IssueListSync["status"];

export const issueListSchema = z.object({
  data: z.array(issueSchema),
  meta: pageMetaSchema,
  sync: issueListSyncSchema,
});
export type IssueList = z.infer<typeof issueListSchema>;

/** Lista separada por vírgula (`style: form, explode: false`) → array; ausente continua ausente. */
const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.split(",").filter((part) => part !== "") : value),
    z.array(item).min(1),
  );

export const ISSUE_ASSIGNEE_FILTERS = ["me", "any"] as const;

/** Query de GET /issues. */
export const listIssuesQuerySchema = pageQuerySchema.extend({
  assignee: z.enum(ISSUE_ASSIGNEE_FILTERS).default("me"),
  state: csv(issueStateSchema).optional(),
  type: csv(issueTypeSchema).optional(),
  projectId: z.uuid().optional(),
});
export type ListIssuesQuery = z.infer<typeof listIssuesQuerySchema>;

/**
 * `IssueDetail`: a tarefa mais a spec atual (feature 011), o histórico de feedback (feature 012) e o PR
 * (feature 014; nulo enquanto nenhum foi aberto).
 */
export const issueDetailSchema = issueSchema.extend({
  spec: specSchema.nullable(),
  feedback: z.array(feedbackSchema),
  pullRequest: pullRequestSchema.nullable(),
});
export type IssueDetail = z.infer<typeof issueDetailSchema>;

/** Resposta de GET /issues/{issueKey}/pull-request/context: o que o `pr-writer` e a ferramenta precisam. */
export const pullRequestContextSchema = z.object({
  issue: issueSchema,
  /** Checkpoint 2 aprovado no ciclo de gates atual. */
  approved: z.boolean(),
  /** Commit dos quatro gates aprovados da última iteração do ciclo; nulo sem rodada aprovada. */
  approvedCommitSha: z.string().nullable(),
  branchName: z.string().nullable(),
  baseBranch: z.string(),
  repository: z.object({ id: z.uuid(), fullName: z.string() }),
  prStandard: z.string().nullable(),
  prConvention: z.string().nullable(),
  specVersion: z.int(),
  acceptanceCriteria: z.array(acceptanceCriterionSchema),
  gateRuns: z.array(gateRunSchema),
  pullRequest: pullRequestSchema.nullable(),
});
export type PullRequestContext = z.infer<typeof pullRequestContextSchema>;

/** `IssueStatus`. */
export const issueStatusSchema = z.object({
  key: z.string(),
  state: issueStateSchema,
  checkpoint: z.enum(CHECKPOINTS).nullable().optional(),
  gateIteration: z.int().optional(),
  gateIterationLimit: z.int().optional(),
  branchName: z.string().nullable().optional(),
  pendingGates: z.array(gateAgentSchema).optional(),
  lastGateRuns: z.array(gateRunSchema).optional(),
  nextStep: z.string(),
  notices: z.array(z.string()),
  blockingHealthChecks: z.array(healthCheckSchema).optional(),
});
export type IssueStatus = z.infer<typeof issueStatusSchema>;

/** Resposta de POST /issues/{issueKey}/gate-runs: o resultado gravado e a tarefa, já no estado decidido. */
export const gateRunRecordedSchema = z.object({ gateRun: gateRunSchema, issue: issueSchema });
export type GateRunRecorded = z.infer<typeof gateRunRecordedSchema>;

/** Checkpoint em que a tarefa espera aprovação humana, e o número dele nos textos. */
export const CHECKPOINT_BY_STATE: Partial<
  Record<IssueState, { checkpoint: (typeof CHECKPOINTS)[number]; number: number }>
> = {
  spec_review: { checkpoint: "plan", number: 1 },
  impl_review: { checkpoint: "implementation", number: 2 },
  pr_draft: { checkpoint: "pull_request", number: 3 },
};

/** Textos da spec 010 (tabela "Textos da interface"). Os três comentários existem também no domínio. */
export const ISSUE_INTAKE_MESSAGES = {
  dorMissingComment: (fields: readonly string[]) =>
    `Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: ${fields.join(", ")}.`,
  noTemplate: (typeLabel: string) =>
    `Não há template configurado para ${typeLabel}. Fale com o PO responsável pelos templates.`,
  unsupportedType: (typeName: string) =>
    `O tipo ${typeName} não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike.`,
  emptyList: "Nenhuma tarefa atribuída a você nos projetos a que você tem acesso.",
  invalidState: (value: string) =>
    `Estado inválido: ${value}. Use um destes: ${ISSUE_STATES.join(", ")}.`,
  invalidType: (value: string) =>
    `Tipo inválido: ${value}. Use um destes: ${ISSUE_TYPES.join(", ")}.`,
  notFound: "Tarefa não encontrada.",
  accountNotLinked: (consoleUrl: string) =>
    `Sua conta do Jira ainda não está vinculada. Vincule em ${consoleUrl}/minha-conta.`,
  trackerUnavailable: "Não foi possível consultar o Jira agora. A lista pode estar desatualizada.",
  syncPending: "O status no Jira ainda está sendo atualizado.",
  editedAfterSpec: (version: number) =>
    `A tarefa foi alterada no Jira depois da spec v${version}. Considere regenerar com /issue-pilot:spec.`,
  notRevalidable: "A Definition of Ready só é validada em tarefas em needs_info ou ready.",
  revalidationUnavailable:
    "Não foi possível validar a tarefa agora. Tente de novo em instantes.",
} as const;

/** Próximo passo sugerido para o estado da tarefa (`IssueStatus.nextStep`). */
export function issueNextStep(
  issue: Pick<Issue, "key" | "state" | "type"> & {
    dorResult?: DorResult | null;
    dorMissingFields?: readonly string[];
  },
  options: {
    pullRequestUrl?: string | null;
    /** O PR foi fechado sem merge (feature 014): em `escalated`, é o motivo da escalada. */
    pullRequestClosed?: boolean;
    /** O PR está em `changes_requested`: em `in_code_review`, a vez é do dev (2026-12-19). */
    pullRequestChangesRequested?: boolean;
  } = {},
): string {
  const { key } = issue;
  const pr = options.pullRequestUrl ? `o PR ${options.pullRequestUrl}` : "o PR";
  switch (issue.state) {
    case "needs_info": {
      if (issue.dorResult === "no_template") {
        return ISSUE_INTAKE_MESSAGES.noTemplate(ISSUE_TYPE_LABELS[issue.type]);
      }
      const missing = issue.dorMissingFields ?? [];
      return missing.length > 0
        ? `Aguarde o PO completar a tarefa no Jira. Faltam os campos: ${missing.join(", ")}.`
        : "Aguarde o PO completar a tarefa no Jira.";
    }
    case "ready":
      return `Rode /issue-pilot:spec --id ${key}.`;
    case "spec_generating":
      return "A spec está sendo gerada. Aguarde o /issue-pilot:spec terminar.";
    case "spec_review":
      return `Revise a spec e rode /issue-pilot:approve --id ${key} ou /issue-pilot:feedback --id ${key} "...".`;
    case "spec_approved":
      return `Rode /issue-pilot:dev --id ${key}.`;
    case "implementing":
      return "A implementação está em andamento.";
    case "quality_check":
      return "Os quality gates estão rodando.";
    case "impl_review":
      return `Revise a implementação e rode /issue-pilot:approve --id ${key} ou /issue-pilot:feedback --id ${key} "...".`;
    case "pr_draft":
      return `Confira ${pr} e rode /issue-pilot:approve --id ${key}.`;
    case "in_code_review":
      if (options.pullRequestChangesRequested && options.pullRequestUrl) {
        return PR_MESSAGES.changesRequestedNextStep(options.pullRequestUrl, key);
      }
      return `Aguarde a revisão d${pr}.`;
    case "done":
      return "Tarefa concluída. Nada a fazer.";
    case "escalated":
      if (options.pullRequestClosed) return PR_MESSAGES.escalatedClosed(key);
      return `Veja o relatório dos gates e rode /issue-pilot:dev --id ${key}.`;
  }
}

/** Linha do `/issue-pilot:status`: "Estado: spec_review (checkpoint 1). Próximo passo: …". */
export function issueStatusLine(state: IssueState, nextStep: string): string {
  const checkpoint = CHECKPOINT_BY_STATE[state];
  return `Estado: ${state}${checkpoint ? ` (checkpoint ${checkpoint.number})` : ""}. Próximo passo: ${nextStep}`;
}
