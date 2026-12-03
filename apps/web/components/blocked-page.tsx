import type { ReactNode } from "react";

/** Página inteira para quem está autenticado mas não pode entrar (sem tenant, convite expirado, suspenso). */
export function BlockedPage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center p-8 text-center">
      <div className="max-w-md">
        <div className="mb-4 font-semibold">issue-pilot</div>
        <h1 className="mb-2 text-xl font-semibold">{title}</h1>
        {children && <p className="text-muted-foreground">{children}</p>}
        <a
          href="/logout"
          className="mt-4 inline-flex h-9 items-center rounded-md border border-border px-3.5 text-sm font-medium hover:bg-muted"
        >
          Sair
        </a>
      </div>
    </main>
  );
}
