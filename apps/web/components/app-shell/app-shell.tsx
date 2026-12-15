import type { Me } from "@issue-pilot/contracts";
import { LogOut } from "lucide-react";
import type { ReactNode } from "react";
import {
  APPROVALS_PATH,
  pendingApprovalsLabel,
} from "@/app/(console)/aprovacoes-pendentes/approval-options";
import { ThemeToggle } from "@/components/theme-toggle";
import { menuFor, primaryRoleLabel } from "@/lib/menu";
import { NavLink } from "./nav-link";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

/** Layout do console: menu lateral filtrado pelas permissões do usuário (GET /me). */
export function AppShell({
  me,
  pendingApprovals = 0,
  children,
}: {
  me: Me;
  /** Overrides e mudanças de escopo aguardando a decisão de quem está logado (selo do menu). */
  pendingApprovals?: number;
  children: ReactNode;
}) {
  const items = menuFor(me.permissions);
  const role = primaryRoleLabel((me.user.roleAssignments ?? []).map((a) => a.roleKey));
  return (
    <div className="grid min-h-screen md:grid-cols-[232px_1fr]">
      <aside className="flex flex-wrap items-center gap-4 border-b border-border px-3 py-4 md:flex-col md:flex-nowrap md:items-stretch md:border-r md:border-b-0">
        <div className="px-2">
          <div className="font-semibold">issue-pilot</div>
          <div className="text-xs text-muted-foreground">{me.tenant.name}</div>
        </div>
        {/* Em tela estreita os itens quebram em linhas: sem isso a página ganha rolagem horizontal. */}
        <nav
          aria-label="Menu principal"
          className="flex min-w-0 flex-wrap gap-0.5 md:flex-col md:flex-nowrap"
        >
          {items.map((item) => (
            <NavLink
              key={item.href}
              item={item}
              badge={
                item.href === APPROVALS_PATH
                  ? { count: pendingApprovals, label: pendingApprovalsLabel(pendingApprovals) }
                  : undefined
              }
            />
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2 text-xs md:mt-auto md:ml-0 md:border-t md:border-border md:pt-2">
          <div
            aria-hidden
            className="grid size-7 place-items-center rounded-full bg-muted text-[11px] font-semibold"
          >
            {initials(me.user.name)}
          </div>
          <div className="hidden min-w-0 flex-1 md:block">
            <div className="truncate">{me.user.name}</div>
            {role && <div className="text-muted-foreground">{role}</div>}
          </div>
          <ThemeToggle />
          <a
            href="/logout"
            aria-label="Sair"
            className="grid size-8 place-items-center rounded-md hover:bg-muted"
          >
            <LogOut className="size-4" aria-hidden />
          </a>
        </div>
      </aside>
      <main className="w-full max-w-[1120px] min-w-0 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
