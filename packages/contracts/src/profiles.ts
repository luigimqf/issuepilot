import { z } from "zod";

// Schemas do perfil da empresa e do perfil do projeto (feature 004) espelhando contracts/openapi.yaml.
// Mensagens são os textos da spec (specs/features/004-perfil-empresa-templates/spec.md).

export const PROFILE_MESSAGES = {
  companySaved: "Perfil da empresa salvo.",
  projectSaved: "Perfil do projeto salvo.",
  repositorySaved: "Perfil do repositório salvo.",
  repositoryReset: "O repositório voltou a usar o perfil do projeto.",
} as const;

export const COMPANY_PROFILE_LIMITS = {
  text: 5000,
  glossaryItems: 200,
  term: 120,
  definition: 1000,
  criteria: 50,
  criterion: 300,
} as const;

export const PROJECT_PROFILE_LIMITS = { long: 2000, short: 500 } as const;

/** Texto opcional de entrada: apara as pontas; vazio, ausente ou nulo vira nulo. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => value || null);

// ── CompanyProfile ──

export const glossaryEntrySchema = z.object({
  term: z.string().trim().min(1).max(COMPANY_PROFILE_LIMITS.term),
  definition: z.string().trim().min(1).max(COMPANY_PROFILE_LIMITS.definition),
});
export type GlossaryEntry = z.infer<typeof glossaryEntrySchema>;

export const definitionCriterionSchema = z.object({
  criterion: z.string().trim().min(1).max(COMPANY_PROFILE_LIMITS.criterion),
});
export type DefinitionCriterion = z.infer<typeof definitionCriterionSchema>;

const glossary = z.array(glossaryEntrySchema).max(COMPANY_PROFILE_LIMITS.glossaryItems);
const criteria = z.array(definitionCriterionSchema).max(COMPANY_PROFILE_LIMITS.criteria);

export const companyProfileSchema = z.object({
  companyDescription: z.string().max(COMPANY_PROFILE_LIMITS.text).nullable().optional(),
  domainGlossary: glossary.optional(),
  definitionOfReady: criteria.optional(),
  definitionOfDone: criteria.optional(),
  prStandard: z.string().max(COMPANY_PROFILE_LIMITS.text).nullable().optional(),
});
export type CompanyProfile = z.infer<typeof companyProfileSchema>;

/** Corpo de PUT /company-profile: substitui o perfil inteiro (chave ausente = nulo ou lista vazia). */
export const companyProfileInputSchema = z.object({
  companyDescription: optionalText(COMPANY_PROFILE_LIMITS.text),
  domainGlossary: glossary.optional().transform((value) => value ?? []),
  definitionOfReady: criteria.optional().transform((value) => value ?? []),
  definitionOfDone: criteria.optional().transform((value) => value ?? []),
  prStandard: optionalText(COMPANY_PROFILE_LIMITS.text),
});
export type CompanyProfileInput = z.infer<typeof companyProfileInputSchema>;

// ── ProjectProfile ──

const profileText = (max: number) => z.string().max(max).nullable().optional();

export const projectProfileSchema = z.object({
  stack: profileText(PROJECT_PROFILE_LIMITS.long),
  testCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  lintCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  typecheckCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  buildCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  branchConvention: profileText(PROJECT_PROFILE_LIMITS.short),
  commitConvention: profileText(PROJECT_PROFILE_LIMITS.short),
  prConvention: profileText(PROJECT_PROFILE_LIMITS.long),
});
export type ProjectProfile = z.infer<typeof projectProfileSchema>;

/** Corpo de PUT /projects/{projectId}/profile: substitui o perfil inteiro (chave ausente = nulo). */
export const projectProfileInputSchema = z.object({
  stack: optionalText(PROJECT_PROFILE_LIMITS.long),
  testCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  lintCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  typecheckCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  buildCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  branchConvention: optionalText(PROJECT_PROFILE_LIMITS.short),
  commitConvention: optionalText(PROJECT_PROFILE_LIMITS.short),
  prConvention: optionalText(PROJECT_PROFILE_LIMITS.long),
});
export type ProjectProfileInput = z.infer<typeof projectProfileInputSchema>;

// ── RepositoryProfile (adendo de 2026-12-06) ──

export const REPOSITORY_PROFILE_SOURCES = ["project", "repository"] as const;

/** Perfil técnico efetivo do repositório: o próprio (`repository`) ou, sem ele, o do projeto (`project`). */
export const repositoryProfileSchema = z.object({
  stack: profileText(PROJECT_PROFILE_LIMITS.long),
  testCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  lintCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  typecheckCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  buildCommand: profileText(PROJECT_PROFILE_LIMITS.short),
  source: z.enum(REPOSITORY_PROFILE_SOURCES),
});
export type RepositoryProfile = z.infer<typeof repositoryProfileSchema>;

/** Corpo de PUT /repositories/{repositoryId}/profile: substitui o perfil próprio inteiro. */
export const repositoryProfileInputSchema = z.object({
  stack: optionalText(PROJECT_PROFILE_LIMITS.long),
  testCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  lintCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  typecheckCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
  buildCommand: optionalText(PROJECT_PROFILE_LIMITS.short),
});
export type RepositoryProfileInput = z.infer<typeof repositoryProfileInputSchema>;
