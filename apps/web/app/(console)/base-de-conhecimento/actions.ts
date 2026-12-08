"use server";

import type { Repository } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type ActionResult<T = object> =
  ({ ok: true } & T) | { ok: false; code: string; message: string };

const PATH = "/base-de-conhecimento";

/** Arquiva o documento: ele sai da lista e da busca (o envio de arquivos passa pelo Route Handler). */
export async function archiveDocumentAction(documentId: string): Promise<ActionResult> {
  const result = await apiFetch<null>(`/knowledge/documents/${encodeURIComponent(documentId)}`, {
    method: "DELETE",
  });
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  revalidatePath(PATH);
  return { ok: true };
}

/** Repositórios vinculados ao projeto, para o escopo de repositório do envio. */
export async function listProjectRepositoriesAction(
  projectId: string,
): Promise<ActionResult<{ data: Array<{ id: string; fullName: string }> }>> {
  const result = await apiFetch<{ data: Repository[] }>(
    `/projects/${encodeURIComponent(projectId)}/repositories`,
  );
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  return { ok: true, data: result.data.data.map(({ id, fullName }) => ({ id, fullName })) };
}
