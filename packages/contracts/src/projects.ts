import { z } from "zod";
import { pageMetaSchema, pageQuerySchema } from "./common.js";
import { integrationProviderSchema } from "./integrations.js";

// Schemas de projetos e repositórios (feature 003) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/003-projetos-repositorios/spec.md).

export const PROJECT_MESSAGES = {
  created: "Projeto criado.",
  duplicateName: "Já existe um projeto com este nome.",
  duplicateKey: (project: string) => `Esta chave do Jira já está ligada ao projeto ${project}.`,
  alreadyLinked: (project: string) => `Este repositório já está vinculado ao projeto ${project}.`,
  githubNotConnected: "Conecte o GitHub para vincular repositórios.",
  repositoryNotFound: "Repositório não encontrado no GitHub.",
} as const;

/** Chave do projeto no Jira (ex. PAG em PAG-42). */
export const ISSUE_TRACKER_PROJECT_KEY_PATTERN = "^[A-Z][A-Z0-9_]+$";

export const CLAUDE_MD_STATUSES = ["unknown", "missing", "invalid", "valid"] as const;
export const claudeMdStatusSchema = z.enum(CLAUDE_MD_STATUSES);
export type ClaudeMdStatus = z.infer<typeof claudeMdStatusSchema>;

export const claudeMdCheckSchema = z.object({
  status: claudeMdStatusSchema,
  commitSha: z.string().nullable().optional(),
  missingSections: z.array(z.string()).optional(),
  conflictingRuleVersionIds: z.array(z.uuid()).optional(),
  checkedAt: z.iso.datetime().nullable().optional(),
  /** Só no modo `content` (feature 008): o conteúdo enviado é igual ao validado no branch padrão. */
  matchesValidated: z.boolean().nullable().optional(),
});
export type ClaudeMdCheck = z.infer<typeof claudeMdCheckSchema>;

/** Tamanho máximo do `CLAUDE.md` enviado pelo plugin (modo `content`, feature 008; ADR-0011). */
export const CLAUDE_MD_CONTENT_MAX = 200_000;

/** Corpo de POST /repositories/{id}/claude-md-check: sem corpo, o servidor lê do GitHub; com `content`, não grava. */
export const claudeMdCheckInputSchema = z.object({
  content: z.string().max(CLAUDE_MD_CONTENT_MAX).optional(),
  commitSha: z.string().max(64).optional(),
});
export type ClaudeMdCheckInput = z.infer<typeof claudeMdCheckInputSchema>;

export const repositorySchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  provider: integrationProviderSchema,
  fullName: z.string(),
  defaultBranch: z.string(),
  claudeMd: claudeMdCheckSchema,
});
export type Repository = z.infer<typeof repositorySchema>;

export const repositoryListSchema = z.object({ data: z.array(repositorySchema).optional() });

/** Query de GET /repositories/resolve (feature 007): o remote `origin` do repositório local. */
export const resolveRepositoryQuerySchema = z.object({
  remoteUrl: z.string().trim().min(1).max(500),
});
export type ResolveRepositoryQuery = z.infer<typeof resolveRepositoryQuerySchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  issueTrackerProjectKey: z.string().nullable().optional(),
  archived: z.boolean().optional(),
  repositories: z.array(repositorySchema).optional(),
  createdAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  issueTrackerProjectKey: z
    .string()
    .regex(new RegExp(ISSUE_TRACKER_PROJECT_KEY_PATTERN))
    .nullable()
    .optional(),
});
export type ProjectInput = z.infer<typeof projectInputSchema>;

/** Corpo de PATCH /projects/{projectId}: ProjectInput + `archived`. */
export const projectUpdateSchema = projectInputSchema.extend({ archived: z.boolean().optional() });
export type ProjectUpdate = z.infer<typeof projectUpdateSchema>;

export const projectListSchema = z.object({
  data: z.array(projectSchema).optional(),
  meta: pageMetaSchema.optional(),
});

export const listProjectsQuerySchema = pageQuerySchema.extend({
  includeArchived: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

export const linkRepositoryInputSchema = z.object({ externalId: z.string() });
export type LinkRepositoryInput = z.infer<typeof linkRepositoryInputSchema>;

export const availableGitRepositorySchema = z.object({
  externalId: z.string().optional(),
  fullName: z.string().optional(),
  defaultBranch: z.string().optional(),
  linkedProjectId: z.uuid().nullable().optional(),
});
export type AvailableGitRepository = z.infer<typeof availableGitRepositorySchema>;

export const availableGitRepositoryListSchema = z.object({
  data: z.array(availableGitRepositorySchema).optional(),
});

export const availableGitRepositoriesQuerySchema = z.object({
  q: z.string().trim().optional(),
});
