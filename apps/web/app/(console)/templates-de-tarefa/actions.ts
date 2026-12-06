"use server";

import type { IssueTemplateField, IssueType } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type ActionResult =
  { ok: true } | { ok: false; code: string; message: string; field?: string };

export interface TemplateInput {
  /** Nulo = padrão da empresa. */
  projectId: string | null;
  issueType: IssueType;
  fields: IssueTemplateField[];
}

/** Chama a API com a sessão do usuário; erros voltam com a mensagem em pt-BR do contrato. */
async function mutate(path: string, method: string, body?: unknown): Promise<ActionResult> {
  const result = await apiFetch(path, { method, body });
  if (result.ok) {
    revalidatePath("/templates-de-tarefa");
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

export async function createTemplateAction(input: TemplateInput) {
  return mutate("/issue-templates", "POST", input);
}

export async function updateTemplateAction(templateId: string, input: TemplateInput) {
  return mutate(`/issue-templates/${templateId}`, "PUT", input);
}

export async function removeTemplateAction(templateId: string) {
  return mutate(`/issue-templates/${templateId}`, "DELETE");
}
