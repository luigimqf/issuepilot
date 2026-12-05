import type { Integration, IssueTrackerStatus, StatusMapping } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { StatusMappingScreen, type JiraAvailability } from "./status-mapping-screen";

export const metadata = { title: "Mapeamento de status — issue-pilot" };

/** Tela Mapeamento de status, padrão da empresa (RF-006; mockup design/telas/mapeamento-de-status.html). */
export default async function StatusMappingPage() {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;
  if (!can(me.permissions, "status_mappings.manage")) {
    return <p className="text-muted-foreground">Você não tem permissão para esta ação.</p>;
  }

  const [mappings, integrations] = await Promise.all([
    apiFetch<{ data: StatusMapping[] }>("/status-mappings"),
    apiFetch<{ data: Integration[] }>("/integrations"),
  ]);
  if (!mappings.ok || !integrations.ok) {
    throw new Error("Não foi possível carregar o mapeamento de status.");
  }

  const jira = integrations.data.data.find((i) => i.provider === "jira");
  let availability: JiraAvailability = { kind: "disconnected" };
  let statuses: IssueTrackerStatus[] = [];
  if (jira && jira.status !== "disconnected") {
    const listed = await apiFetch<{ data: IssueTrackerStatus[] }>(
      "/integrations/issue-tracker/statuses",
    );
    if (listed.ok) {
      availability = { kind: "available" };
      statuses = listed.data.data;
    } else {
      availability = { kind: "unavailable", message: listed.error.message };
    }
  }

  return (
    <StatusMappingScreen
      mappings={mappings.data.data}
      statuses={statuses}
      jira={availability}
      canManageIntegrations={can(me.permissions, "integrations.manage")}
    />
  );
}
