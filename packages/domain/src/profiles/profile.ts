// Perfil da empresa e perfil do projeto (RF-007; spec 004): documentos únicos por tenant e por projeto,
// substituídos por inteiro a cada salvamento. Sem I/O.

export type ProfileEventType = "company_profile.updated" | "project_profile.updated";

export interface CompanyProfileState {
  companyDescription: string | null;
  domainGlossary: ReadonlyArray<{ term: string; definition: string }>;
  definitionOfReady: ReadonlyArray<{ criterion: string }>;
  definitionOfDone: ReadonlyArray<{ criterion: string }>;
  prStandard: string | null;
}

export const EMPTY_COMPANY_PROFILE: CompanyProfileState = {
  companyDescription: null,
  domainGlossary: [],
  definitionOfReady: [],
  definitionOfDone: [],
  prStandard: null,
};

export const PROJECT_PROFILE_FIELDS = [
  "stack",
  "testCommand",
  "lintCommand",
  "typecheckCommand",
  "buildCommand",
  "branchConvention",
  "commitConvention",
  "prConvention",
] as const;
export type ProjectProfileField = (typeof PROJECT_PROFILE_FIELDS)[number];
export type ProjectProfileState = Record<ProjectProfileField, string | null>;

export const EMPTY_PROJECT_PROFILE: ProjectProfileState = {
  stack: null,
  testCommand: null,
  lintCommand: null,
  typecheckCommand: null,
  buildCommand: null,
  branchConvention: null,
  commitConvention: null,
  prConvention: null,
};

const COMPANY_PROFILE_FIELDS = [
  "companyDescription",
  "domainGlossary",
  "definitionOfReady",
  "definitionOfDone",
  "prStandard",
] as const satisfies ReadonlyArray<keyof CompanyProfileState>;

/** Nomes dos campos que mudaram (payload de `company_profile.updated`: sem o texto digitado). */
export function companyProfileChanges(
  before: CompanyProfileState,
  after: CompanyProfileState,
): string[] {
  return COMPANY_PROFILE_FIELDS.filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}

/** Nomes dos campos que mudaram (payload de `project_profile.updated`: sem o texto digitado). */
export function projectProfileChanges(
  before: ProjectProfileState,
  after: ProjectProfileState,
): string[] {
  return PROJECT_PROFILE_FIELDS.filter((field) => before[field] !== after[field]);
}

// ── Perfil do repositório (adendo de 2026-12-06) ──
// Um projeto pode ter repositórios com stacks diferentes: o repositório com perfil próprio usa a sua stack e
// os seus comandos no lugar dos do projeto, por inteiro. As convenções ficam só no projeto.

export const REPOSITORY_PROFILE_FIELDS = [
  "stack",
  "testCommand",
  "lintCommand",
  "typecheckCommand",
  "buildCommand",
] as const satisfies ReadonlyArray<ProjectProfileField>;
export type RepositoryProfileField = (typeof REPOSITORY_PROFILE_FIELDS)[number];
export type RepositoryProfileState = Record<RepositoryProfileField, string | null>;

export type RepositoryProfileSource = "project" | "repository";
export type RepositoryProfileEventType =
  "repository_profile.updated" | "repository_profile.removed";

export const EMPTY_REPOSITORY_PROFILE: RepositoryProfileState = {
  stack: null,
  testCommand: null,
  lintCommand: null,
  typecheckCommand: null,
  buildCommand: null,
};

const technicalPart = (profile: RepositoryProfileState): RepositoryProfileState => ({
  stack: profile.stack,
  testCommand: profile.testCommand,
  lintCommand: profile.lintCommand,
  typecheckCommand: profile.typecheckCommand,
  buildCommand: profile.buildCommand,
});

/**
 * Perfil técnico efetivo de um repositório: o próprio, por inteiro (campo nulo não herda), ou, sem ele, a
 * parte técnica do perfil do projeto.
 */
export function resolveRepositoryProfile(
  projectProfile: RepositoryProfileState | null,
  repositoryProfile: RepositoryProfileState | null,
): RepositoryProfileState & { source: RepositoryProfileSource } {
  if (repositoryProfile) return { ...technicalPart(repositoryProfile), source: "repository" };
  return { ...technicalPart(projectProfile ?? EMPTY_REPOSITORY_PROFILE), source: "project" };
}

/** Nomes dos campos que mudaram (payload de `repository_profile.updated`: sem o texto digitado). */
export function repositoryProfileChanges(
  before: RepositoryProfileState,
  after: RepositoryProfileState,
): string[] {
  return REPOSITORY_PROFILE_FIELDS.filter((field) => before[field] !== after[field]);
}
