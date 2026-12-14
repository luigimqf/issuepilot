import { redirect } from "next/navigation";
import { loadMe } from "@/lib/me";
import { loadPendingApprovals } from "@/lib/pending-approvals";
import { approvalTabsFor, parseApprovalTab } from "./approval-options";
import { ApprovalsScreen } from "./approvals-screen";

export const metadata = { title: "Aprovações pendentes — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Tela Aprovações pendentes (RF-019 e RF-020; mockup design/telas/aprovacoes-pendentes.html). A aba vem da
 * query (`?aba=escopo`); cada aba só aparece para quem tem a permissão dela em algum projeto.
 */
export default async function ApprovalsPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const tabs = approvalTabsFor(result.me.permissions);
  const tab = parseApprovalTab(await searchParams, tabs);
  // Quem não decide nada não tem o item no menu; pelo endereço, volta ao Início.
  if (!tab) redirect("/");
  const pending = await loadPendingApprovals();
  return (
    <ApprovalsScreen
      tab={tab}
      tabs={tabs}
      overrides={pending.overrides ?? []}
      scopeChanges={pending.scopeChanges ?? []}
      loadFailed={pending.failed}
    />
  );
}
