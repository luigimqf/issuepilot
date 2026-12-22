import { auditVisibility } from "@issue-pilot/domain";
import { redirect } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { loadAudit } from "./audit-loader";
import { auditHref, totalPages } from "./audit-options";
import { AuditScreen } from "./audit-screen";

export const metadata = { title: "Auditoria — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Tela Auditoria (RF-025, feature 015; mockup design/telas/auditoria.html). Só leitura: não há `actions.ts`.
 * Os filtros, a página e o evento aberto vêm da query:
 * `?tarefa=&projeto=&ator=&tipo=&de=&ate=&ordem=&pagina=&evento=`.
 */
export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { permissions } = result.me;
  // Quem não tem `audit.read` em lugar nenhum não tem o item no menu; pelo endereço, volta ao Início.
  if (!auditVisibility(permissions)) redirect("/");

  const loaded = await loadAudit(apiFetch, permissions, await searchParams);
  // Página além da última: volta para a última.
  if (loaded.list && loaded.list.events.length === 0 && loaded.list.total > 0) {
    redirect(auditHref({ ...loaded.filters, page: totalPages(loaded.list.total) }));
  }
  return (
    <AuditScreen
      filters={loaded.filters}
      projects={loaded.projects}
      people={loaded.people}
      events={loaded.list?.events ?? null}
      total={loaded.list?.total ?? 0}
      detail={loaded.detail}
      detailFailed={loaded.detailFailed}
    />
  );
}
