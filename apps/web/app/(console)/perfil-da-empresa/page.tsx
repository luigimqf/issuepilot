import type { CompanyProfile } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { CompanyProfileScreen } from "./company-profile-screen";

export const metadata = { title: "Perfil da empresa — issue-pilot" };

/**
 * Tela Perfil da empresa (RF-007; mockup design/telas/perfil-da-empresa.html). Qualquer usuário do tenant lê;
 * só quem tem `company_profile.manage` edita (os demais veem os dados para leitura).
 */
export default async function CompanyProfilePage() {
  const result = await loadMe();
  if (result.kind !== "ok") return null;

  const profile = await apiFetch<CompanyProfile>("/company-profile");
  if (!profile.ok) throw new Error("Não foi possível carregar o perfil da empresa.");

  return (
    <CompanyProfileScreen
      profile={profile.data}
      canEdit={can(result.me.permissions, "company_profile.manage")}
    />
  );
}
