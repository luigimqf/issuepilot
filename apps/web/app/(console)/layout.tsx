import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell/app-shell";
import { BlockedPage } from "@/components/blocked-page";
import { activationCodeFromUrl } from "@/lib/activation-return";
import { loadMe } from "@/lib/me";
import { loadPendingApprovals, pendingApprovalsCount } from "@/lib/pending-approvals";

// Depende da sessão de cada requisição: nunca pré-renderizar.
export const dynamic = "force-dynamic";

/** Toda tela do console passa por GET /me: login, "sem tenant", convite expirado ou o console. */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const result = await loadMe();
  switch (result.kind) {
    case "anonymous": {
      // Quem veio do /issue-pilot:login volta à tela de ativação, com o código, depois do login. O endereço
      // pedido chega no header `x-url`, posto pelo proxy do AuthKit.
      const code = activationCodeFromUrl((await headers()).get("x-url"));
      return redirect(code ? `/login?codigo=${code}` : "/login");
    }
    case "no-tenant":
      return (
        <BlockedPage title={result.message}>
          Peça ao administrador da sua empresa um convite para o seu e-mail corporativo.
        </BlockedPage>
      );
    case "expired":
    case "forbidden":
      return <BlockedPage title={result.message} />;
    case "ok": {
      // Selo de "Aprovações pendentes": só consulta a API para quem decide alguma coisa.
      const pending = pendingApprovalsCount(await loadPendingApprovals());
      return (
        <AppShell me={result.me} pendingApprovals={pending}>
          {children}
        </AppShell>
      );
    }
  }
}
