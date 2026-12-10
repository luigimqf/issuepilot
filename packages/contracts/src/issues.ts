// Tarefas da pipeline (feature 009): transições pela máquina de estados e comentários no issue tracker.
// Espelha contracts/openapi.yaml (schemas Issue e os corpos de /issues/{issueKey}/transitions e /comments).
import { z } from "zod";
import { userSchema } from "./identity.js";
import { issueStateSchema } from "./integrations.js";
import { issueTypeSchema } from "./issue-templates.js";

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
  dorMissingFields: z.array(z.string()).optional(),
  externalUrl: z.url(),
  externalSyncStatus: externalSyncStatusSchema.optional(),
  externallyUpdatedSinceSpec: z.boolean().optional(),
  gateIteration: z.int().optional(),
  branchName: z.string().nullable().optional(),
});
export type Issue = z.infer<typeof issueSchema>;

export const issueTransitionInputSchema = z.object({
  to: issueStateSchema,
  reason: z.string().max(ISSUE_LIMITS.transitionReason).optional(),
});
export type IssueTransitionInput = z.infer<typeof issueTransitionInputSchema>;

export const issueCommentInputSchema = z.object({
  body: z.string().min(1).max(ISSUE_LIMITS.commentBody),
});
export type IssueCommentInput = z.infer<typeof issueCommentInputSchema>;
