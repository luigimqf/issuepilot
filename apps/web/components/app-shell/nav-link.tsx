"use client";

import {
  BookOpen,
  Building2,
  FileText,
  FolderGit2,
  GitCompareArrows,
  History,
  Home,
  Inbox,
  Laptop,
  Plug,
  Scale,
  User,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import type { MenuItem } from "@/lib/menu";

const ICONS = {
  home: Home,
  users: Users,
  plug: Plug,
  folder: FolderGit2,
  map: GitCompareArrows,
  building: Building2,
  file: FileText,
  scale: Scale,
  book: BookOpen,
  inbox: Inbox,
  laptop: Laptop,
  history: History,
  user: User,
} as const;

export function NavLink({
  item,
  badge,
}: {
  item: MenuItem;
  /** Contagem no selo do item, com o complemento lido por leitores de tela; sem ela, não há selo. */
  badge?: { count: number; label: string };
}) {
  const pathname = usePathname();
  const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
  const Icon = ICONS[item.icon];
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
        active && "bg-muted font-medium text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {item.label}
      {badge && badge.count > 0 && (
        <>
          <span className="sr-only">{badge.label}</span>
          <span
            aria-hidden
            className="ml-auto min-w-5 rounded-full border border-border bg-muted px-1.5 text-center text-[11px] font-semibold text-foreground"
          >
            {badge.count}
          </span>
        </>
      )}
    </Link>
  );
}
