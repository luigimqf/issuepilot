"use server";

import {
  OAUTH_BINDING_COOKIE,
  OAUTH_BINDING_MAX_AGE_SECONDS,
  oauthBindingCookiePath,
  type Integration,
  type IntegrationProvider,
  type OAuthStartResponse,
} from "@issue-pilot/contracts";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { apiFetch } from "@/lib/api";
import { appUrl, publicApiUrl } from "@/lib/env";

export type IntegrationActionResult<T = undefined> =
  { ok: true; data: T } | { ok: false; code: string; message: string };

const PATH = "/integracoes";

/**
 * POST /integrations/{provider}/oauth/start: grava o cookie que liga o `state` a este navegador (o callback
 * da API recusa sem ele) e devolve só a URL do fornecedor; o `stateBinding` não chega ao JS da página.
 */
export async function startConnectionAction(
  provider: IntegrationProvider,
): Promise<IntegrationActionResult<string>> {
  const result = await apiFetch<OAuthStartResponse>(`/integrations/${provider}/oauth/start`, {
    method: "POST",
  });
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  (await cookies()).set(OAUTH_BINDING_COOKIE, result.data.stateBinding, {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https:"),
    path: oauthBindingCookiePath(publicApiUrl(), provider),
    maxAge: OAUTH_BINDING_MAX_AGE_SECONDS,
  });
  return { ok: true, data: result.data.authorizeUrl };
}

/** POST /integrations/{id}/test: devolve a integração com o resultado do teste. */
export async function testConnectionAction(
  integrationId: string,
): Promise<IntegrationActionResult<Integration>> {
  const result = await apiFetch<Integration>(`/integrations/${integrationId}/test`, {
    method: "POST",
  });
  revalidatePath(PATH);
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  return { ok: true, data: result.data };
}

/** DELETE /integrations/{id}. */
export async function disconnectAction(integrationId: string): Promise<IntegrationActionResult> {
  const result = await apiFetch(`/integrations/${integrationId}`, { method: "DELETE" });
  revalidatePath(PATH);
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
  return { ok: true, data: undefined };
}
