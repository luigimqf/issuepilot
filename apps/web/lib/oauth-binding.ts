import {
  OAUTH_BINDING_COOKIE,
  OAUTH_BINDING_MAX_AGE_SECONDS,
  oauthBindingCookiePath,
  type IntegrationProvider,
} from "@issue-pilot/contracts";
import { cookies } from "next/headers";
import { appUrl, publicApiUrl } from "@/lib/env";

/**
 * Grava o cookie que liga o `state` a este navegador: o callback da API recusa a volta do fornecedor sem ele.
 * Só em server action (conexão de integração e vínculo da própria conta); o `stateBinding` nunca chega ao JS
 * da página.
 */
export async function setOAuthBindingCookie(
  provider: IntegrationProvider,
  stateBinding: string,
): Promise<void> {
  (await cookies()).set(OAUTH_BINDING_COOKIE, stateBinding, {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https:"),
    path: oauthBindingCookiePath(publicApiUrl(), provider),
    maxAge: OAUTH_BINDING_MAX_AGE_SECONDS,
  });
}
