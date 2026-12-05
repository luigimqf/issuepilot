import { integrationProviderSchema, type Integration } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { isConnectionResult, JIRA_ONLY_RESULTS } from "./connection-results";
import { IntegrationsScreen } from "./integrations-screen";

export const metadata = { title: "Integrações — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Tela Integrações (RF-005; mockup design/telas/integracoes.html). */
export default async function IntegrationsPage({ searchParams }: { searchParams: SearchParams }) {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  if (!can(result.me.permissions, "integrations.manage")) {
    return <p className="text-muted-foreground">Você não tem permissão para esta ação.</p>;
  }

  const integrations = await apiFetch<{ data: Integration[] }>("/integrations");
  if (!integrations.ok) throw new Error("Não foi possível carregar as integrações.");

  // Volta do fornecedor: /integracoes?resultado=<...>&fornecedor=<jira|github> (contrato do callback). Com
  // fornecedor não reconhecido, a API manda só `resultado=erro` e a tela mostra o texto genérico.
  const params = await searchParams;
  const fornecedor = integrationProviderSchema.safeParse(params.fornecedor);
  // `outro_site` e `site_trocado` só valem com `fornecedor=jira`.
  const outcome = !isConnectionResult(params.resultado)
    ? null
    : fornecedor.success
      ? JIRA_ONLY_RESULTS.includes(params.resultado) && fornecedor.data !== "jira"
        ? null
        : { result: params.resultado, provider: fornecedor.data }
      : params.resultado === "erro"
        ? { result: params.resultado, provider: null }
        : null;

  return <IntegrationsScreen integrations={integrations.data.data} outcome={outcome} />;
}
