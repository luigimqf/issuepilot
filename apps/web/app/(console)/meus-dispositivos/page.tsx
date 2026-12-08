import type { CliToken } from "@issue-pilot/contracts";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { DevicesScreen } from "./devices-screen";

export const metadata = { title: "Meus dispositivos — issue-pilot" };

/** Tela Meus dispositivos (RF-011; mockup design/telas/meus-dispositivos.html): os tokens de CLI da pessoa. */
export default async function DevicesPage() {
  const me = await loadMe();
  if (me.kind !== "ok") return null;
  const tokens = await apiFetch<{ data: CliToken[] }>("/cli/tokens");
  if (!tokens.ok) throw new Error("Não foi possível carregar os dispositivos.");
  return <DevicesScreen devices={tokens.data.data} />;
}
