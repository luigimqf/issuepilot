import type { Invitation, Role, User } from "@issue-pilot/contracts";
import { can } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { UsersAndRoles } from "./users-and-roles";

export const metadata = { title: "Usuários e papéis — issue-pilot" };

/** Tela Usuários e papéis + Configurações da pipeline (RF-003; mockup design/telas/usuarios-e-papeis.html). */
export default async function UsersPage() {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;
  if (!can(me.permissions, "users.manage")) {
    return <p className="text-muted-foreground">Você não tem permissão para esta ação.</p>;
  }

  const [users, invitations, roles] = await Promise.all([
    apiFetch<{ data: User[] }>("/users?pageSize=100"),
    apiFetch<{ data: Invitation[] }>("/invitations"),
    apiFetch<{ data: Role[] }>("/roles"),
  ]);
  if (!users.ok || !invitations.ok || !roles.ok)
    throw new Error("Não foi possível carregar usuários e papéis.");

  return (
    <UsersAndRoles
      currentUserId={me.user.id}
      tenant={me.tenant}
      users={users.data.data}
      invitations={invitations.data.data.filter(
        (i) => i.status === "pending" || i.status === "expired",
      )}
      roles={roles.data.data}
    />
  );
}
