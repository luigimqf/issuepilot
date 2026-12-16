import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { loadLinkedAccounts, parseLinkResult } from "./account-options";
import { AccountScreen } from "./account-screen";

export const metadata = { title: "Minha conta — issue-pilot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Tela Minha conta (RF-029; mockup design/telas/minha-conta.html): as contas externas da própria pessoa. */
export default async function AccountPage({ searchParams }: { searchParams: SearchParams }) {
  const me = await loadMe();
  if (me.kind !== "ok") return null;
  const accounts = await loadLinkedAccounts(apiFetch);
  return <AccountScreen accounts={accounts} result={parseLinkResult(await searchParams)} />;
}
