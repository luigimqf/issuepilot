import { signOut } from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextRequest } from "next/server";
import { FAKE_SESSION_COOKIE, identityMode, workosConfigured } from "@/lib/env";

/** Sair: encerra a sessão do AuthKit (ou apaga a sessão de teste) e volta ao login. */
export async function GET(request: NextRequest) {
  if (identityMode() === "workos" && workosConfigured()) {
    await signOut({ returnTo: new URL("/login", request.url).toString() });
  }
  const response = NextResponse.redirect(new URL("/login", request.url));
  response.cookies.delete(FAKE_SESSION_COOKIE);
  return response;
}
