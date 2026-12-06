"use server";

import type {
  AvailableGitRepository,
  ProjectProfile,
  RepositoryProfile,
} from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type ActionResult =
  { ok: true } | { ok: false; code: string; message: string; field?: string };

const PATH = "/projetos";

/** Chama a API com a sessão do usuário; erros voltam com a mensagem em pt-BR do contrato. */
async function mutate(path: string, method: string, body?: unknown): Promise<ActionResult> {
  const result = await apiFetch(path, { method, body });
  if (result.ok) {
    revalidatePath(PATH);
    return { ok: true };
  }
  const field = result.error.details?.[0]?.field;
  return {
    ok: false,
    code: result.error.code,
    message: result.error.message,
    ...(field ? { field } : {}),
  };
}

export async function createProjectAction(input: { name: string; key: string }) {
  return mutate("/projects", "POST", {
    name: input.name.trim(),
    issueTrackerProjectKey: input.key.trim() || null,
  });
}

export async function updateProjectAction(projectId: string, input: { name: string; key: string }) {
  return mutate(`/projects/${projectId}`, "PATCH", {
    name: input.name.trim(),
    issueTrackerProjectKey: input.key.trim() || null,
  });
}

export async function setArchivedAction(projectId: string, name: string, archived: boolean) {
  return mutate(`/projects/${projectId}`, "PATCH", { name, archived });
}

export async function linkRepositoryAction(projectId: string, externalId: string) {
  return mutate(`/projects/${projectId}/repositories`, "POST", { externalId });
}

export async function unlinkRepositoryAction(repositoryId: string) {
  return mutate(`/repositories/${repositoryId}`, "DELETE");
}

export async function revalidateClaudeMdAction(repositoryId: string) {
  return mutate(`/repositories/${repositoryId}/claude-md-check`, "POST");
}

/** Repositórios da instalação do GitHub (424 com o texto de conectar, se o GitHub não estiver conectado). */
export async function listAvailableRepositoriesAction(): Promise<
  { ok: true; data: AvailableGitRepository[] } | { ok: false; code: string; message: string }
> {
  const result = await apiFetch<{ data: AvailableGitRepository[] }>(
    "/integrations/git/repositories",
  );
  if (result.ok) return { ok: true, data: result.data.data };
  return { ok: false, code: result.error.code, message: result.error.message };
}

// ── Perfil do projeto e dos repositórios (feature 004) ──

export interface ProjectProfiles {
  project: ProjectProfile;
  /** Perfil técnico efetivo de cada repositório do projeto, pelo id. */
  repositories: Record<string, RepositoryProfile>;
}

/** Carregados quando a seção "Perfil do projeto" é aberta. */
export async function loadProjectProfilesAction(
  projectId: string,
  repositoryIds: string[],
): Promise<{ ok: true; data: ProjectProfiles } | { ok: false; message: string }> {
  const [project, ...repositories] = await Promise.all([
    apiFetch<ProjectProfile>(`/projects/${projectId}/profile`),
    ...repositoryIds.map((id) => apiFetch<RepositoryProfile>(`/repositories/${id}/profile`)),
  ]);
  if (!project.ok) return { ok: false, message: project.error.message };
  const byId: Record<string, RepositoryProfile> = {};
  for (const [index, result] of repositories.entries()) {
    if (!result.ok) return { ok: false, message: result.error.message };
    byId[repositoryIds[index]!] = result.data;
  }
  return { ok: true, data: { project: project.data, repositories: byId } };
}

export async function saveProjectProfileAction(projectId: string, input: ProjectProfile) {
  return mutate(`/projects/${projectId}/profile`, "PUT", input);
}

export async function saveRepositoryProfileAction(
  repositoryId: string,
  input: Omit<RepositoryProfile, "source">,
) {
  return mutate(`/repositories/${repositoryId}/profile`, "PUT", input);
}

/** O repositório volta a usar o perfil do projeto. */
export async function resetRepositoryProfileAction(repositoryId: string) {
  return mutate(`/repositories/${repositoryId}/profile`, "DELETE");
}
