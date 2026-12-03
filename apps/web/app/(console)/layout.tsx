import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell/app-shell";
import { BlockedPage } from "@/components/blocked-page";
import { loadMe } from "@/lib/me";

// Depende da sessão de cada requisição: nunca pré-renderizar.
export const dynamic = "force-dynamic";

/** Toda tela do console passa por GET /me: login, "sem tenant", convite expirado ou o console. */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const result = await loadMe();
  switch (result.kind) {
    case "anonymous":
      return redirect("/login");
    case "no-tenant":
      return (
        <BlockedPage title={result.message}>
          Peça ao administrador da sua empresa um convite para o seu e-mail corporativo.
        </BlockedPage>
      );
    case "expired":
    case "forbidden":
      return <BlockedPage title={result.message} />;
    case "ok":
      return <AppShell me={result.me}>{children}</AppShell>;
  }
}
