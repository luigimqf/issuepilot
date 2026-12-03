import "server-only";
import { withAuth } from "@workos-inc/authkit-nextjs";
import { cookies } from "next/headers";
import { FAKE_SESSION_COOKIE, identityMode, workosConfigured } from "./env";

/** Token da sessão do console, repassado à API como Bearer (a API valida). `null` = não autenticado. */
export async function getSessionToken(): Promise<string | null> {
  if (identityMode() === "fake") {
    return (await cookies()).get(FAKE_SESSION_COOKIE)?.value ?? null;
  }
  if (!workosConfigured()) return null;
  const { accessToken } = await withAuth();
  return accessToken ?? null;
}
