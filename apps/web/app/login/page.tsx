import { redirect } from "next/navigation";
import { normalizeUserCode } from "@issue-pilot/domain";
import { activationPath } from "@/lib/activation-return";
import { identityMode, workosConfigured } from "@/lib/env";
import { getSessionToken } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Login do console: redireciona para o AuthKit (WorkOS). `?codigo=` é o código do /issue-pilot:login de quem
 * abriu a tela de ativação sem sessão: depois do login, a pessoa volta para lá.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ codigo?: string | string[] }>;
}) {
  const { codigo } = await searchParams;
  const code = normalizeUserCode((Array.isArray(codigo) ? codigo[0] : codigo) ?? "");
  if (await getSessionToken()) redirect(activationPath(code) ?? "/");
  // A URL do AuthKit é gerada em /auth/sign-in (Route Handler): ela grava o cookie do PKCE.
  if (identityMode() === "workos" && workosConfigured()) {
    redirect(code ? `/auth/sign-in?codigo=${code}` : "/auth/sign-in");
  }
  return (
    <main className="grid min-h-screen place-items-center p-8 text-center">
      <div className="max-w-md">
        <h1 className="mb-2 text-xl font-semibold">issue-pilot</h1>
        <p className="text-muted-foreground">
          {identityMode() === "fake"
            ? "Ambiente de teste: entre com uma sessão de teste."
            : "O login ainda não foi configurado neste ambiente (WORKOS_* no .env)."}
        </p>
      </div>
    </main>
  );
}
