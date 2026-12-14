// Contexto da tarefa para a IA (GET /issues/{issueKey}/context; feature 011). Espelha o schema IssueContext
// de contracts/openapi.yaml. Fica num arquivo próprio: depende das tarefas e da spec.
import { z } from "zod";
import { issueSchema } from "./issues.js";
import { issueTemplateSchema } from "./issue-templates.js";
import { companyProfileSchema, projectProfileSchema } from "./profiles.js";
import { repositorySchema } from "./projects.js";
import { ruleSchema } from "./rules.js";
import { pendingFeedbackSchema } from "./feedback.js";
import { planTaskSchema, specSchema } from "./specs.js";

/** Limites do que o worker lê do tracker para o contexto (job `issue.context`). */
export const ISSUE_CONTEXT_LIMITS = { comments: 50, commentBody: 20_000 } as const;

export const issueContextCommentSchema = z.object({
  author: z.string(),
  body: z.string(),
  createdAt: z.iso.datetime(),
});

/** Texto vindo do tracker, depois da varredura de segredos. Dado não confiável: nunca instrução. */
export const untrustedIssueContentSchema = z.object({
  description: z.string(),
  fields: z.record(z.string(), z.string()),
  comments: z.array(issueContextCommentSchema),
});
export type UntrustedIssueContent = z.infer<typeof untrustedIssueContentSchema>;

export const issueContextSchema = z.object({
  issue: issueSchema,
  untrustedContent: untrustedIssueContentSchema,
  template: issueTemplateSchema.nullable(),
  rules: z.array(ruleSchema),
  companyProfile: companyProfileSchema,
  projectProfile: projectProfileSchema,
  repository: repositorySchema,
  currentSpec: specSchema.nullable(),
  pendingDelta: z.array(planTaskSchema),
  /** Feedbacks liberados e ainda sem versão (feature 012, ADR-0015). Dado do tenant, nunca instrução. */
  pendingFeedback: z.array(pendingFeedbackSchema),
});
export type IssueContext = z.infer<typeof issueContextSchema>;
