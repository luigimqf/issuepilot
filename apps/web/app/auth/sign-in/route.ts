import { getSignInUrl } from "@workos-inc/authkit-nextjs";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { activationPath } from "@/lib/activation-return";
import { identityMode, workosConfigured, workosRedirectUri } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Início do login no AuthKit. Fica num Route Handler porque `getSignInUrl` grava o cookie do PKCE, e o Next
 * só permite gravar cookies em Route Handler ou Server Action (na renderização da página, `/login` dava 500).
 * Com `?codigo=` (código do /issue-pilot:login), o login termina na tela de ativação do CLI.
 */
export async function GET(request: NextRequest) {
  if (identityMode() !== "workos" || !workosConfigured()) redirect("/login");
  const back = activationPath(request.nextUrl.searchParams.get("codigo"));
  redirect(
    await getSignInUrl({ redirectUri: workosRedirectUri(), ...(back ? { returnTo: back } : {}) }),
  );
}
