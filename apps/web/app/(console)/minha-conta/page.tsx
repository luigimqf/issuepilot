import type { LinkedAccount } from "@issue-pilot/contracts";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { parseLinkResult } from "./account-options";
import { AccountScreen } from "./account-screen";

export const metadata = { title: "Minha conta — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Tela Minha conta (RF-029; mockup design/telas/minha-conta.html): as contas externas da própria pessoa. */
export default async function AccountPage({ searchParams }: { searchParams: SearchParams }) {
  const me = await loadMe();
  if (me.kind !== "ok") return null;
  const accounts = await apiFetch<{ data: LinkedAccount[] }>("/me/linked-accounts");
  if (!accounts.ok) throw new Error("Não foi possível carregar as contas vinculadas.");
  return (
    <AccountScreen accounts={accounts.data.data} result={parseLinkResult(await searchParams)} />
  );
}
