import { getSignInUrl } from "@workos-inc/authkit-nextjs";
import { redirect } from "next/navigation";
import { identityMode, workosConfigured, workosRedirectUri } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Início do login no AuthKit. Fica num Route Handler porque `getSignInUrl` grava o cookie do PKCE, e o Next
 * só permite gravar cookies em Route Handler ou Server Action (na renderização da página, `/login` dava 500).
 */
export async function GET() {
  if (identityMode() !== "workos" || !workosConfigured()) redirect("/login");
  redirect(await getSignInUrl({ redirectUri: workosRedirectUri() }));
}
