import { authkitProxy } from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

// Proxy do Next 16 (antigo middleware): mantém e renova a sessão do AuthKit em toda requisição.
// No modo de teste (IDENTITY_PROVIDER=fake) ou sem WorkOS configurado, não faz nada.
const authkit = authkitProxy({ redirectUri: process.env.WORKOS_REDIRECT_URI || undefined });

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const configured =
    process.env.WORKOS_CLIENT_ID &&
    process.env.WORKOS_API_KEY &&
    process.env.WORKOS_COOKIE_PASSWORD;
  if (process.env.IDENTITY_PROVIDER === "fake" || !configured) return NextResponse.next();
  return authkit(request, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
