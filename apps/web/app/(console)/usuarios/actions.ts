"use server";

import type { RoleKey } from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

export type ActionResult =
  { ok: true } | { ok: false; code: string; message: string; field?: string };

const PATH = "/usuarios";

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

export async function inviteAction(input: {
  email: string;
  roleKey: RoleKey;
  projectId: string | null;
}) {
  return mutate("/invitations", "POST", {
    email: input.email.trim(),
    roles: [{ roleKey: input.roleKey, projectId: input.projectId }],
  });
}

export async function revokeInvitationAction(invitationId: string) {
  return mutate(`/invitations/${invitationId}`, "DELETE");
}

export async function assignRoleAction(userId: string, roleKey: RoleKey, projectId: string | null) {
  return mutate(`/users/${userId}/role-assignments`, "POST", { roleKey, projectId });
}

export async function removeRoleAction(assignmentId: string) {
  return mutate(`/role-assignments/${assignmentId}`, "DELETE");
}

export async function setUserStatusAction(userId: string, status: "active" | "deactivated") {
  return mutate(`/users/${userId}`, "PATCH", { status });
}

export async function setJiraAccountAction(userId: string, accountId: string) {
  return mutate(`/users/${userId}`, "PATCH", { issueTrackerAccountId: accountId.trim() || null });
}

export async function saveSettingsAction(input: {
  gateIterationLimit: number;
  scopeChangeApprover: "po_only" | "po_or_tech_lead";
}) {
  return mutate("/tenant", "PATCH", input);
}
