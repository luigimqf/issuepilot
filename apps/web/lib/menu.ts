import {
  BASE_ROLES,
  can,
  type EffectivePermission,
  type Permission,
  type RoleKey,
} from "@issue-pilot/domain";

export interface MenuItem {
  href: string;
  label: string;
  icon:
    | "home"
    | "users"
    | "plug"
    | "folder"
    | "map"
    | "building"
    | "file"
    | "scale"
    | "book"
    | "inbox"
    | "laptop"
    | "history"
    | "user";
  /** Permissão no tenant inteiro exigida para ver o item; nulo = todos. */
  permission: Permission | null;
  /** Basta ter a permissão em algum projeto (a tela mostra só o que o escopo do usuário alcança). */
  anyScope?: boolean;
  /** Outras permissões que também dão acesso ao item, em qualquer escopo (a tela separa por aba). */
  orAnyScope?: readonly Permission[];
}

/** Menu do console. Cada tela mostra só o que o papel pode ver (design/README.md). */
export const MENU: readonly MenuItem[] = [
  { href: "/", label: "Início", icon: "home", permission: null },
  { href: "/usuarios", label: "Usuários e papéis", icon: "users", permission: "users.manage" },
  { href: "/integracoes", label: "Integrações", icon: "plug", permission: "integrations.manage" },
  // Todos os papéis: a lista de projetos é filtrada pelo acesso (feature 003).
  { href: "/projetos", label: "Projetos", icon: "folder", permission: null },
  {
    href: "/mapeamento-de-status",
    label: "Mapeamento de status",
    icon: "map",
    permission: "status_mappings.manage",
  },
  {
    href: "/perfil-da-empresa",
    label: "Perfil da empresa",
    icon: "building",
    permission: "company_profile.manage",
  },
  // Quem gerencia templates só de um projeto também entra (feature 004).
  {
    href: "/templates-de-tarefa",
    label: "Templates de tarefa",
    icon: "file",
    permission: "issue_templates.manage",
    anyScope: true,
  },
  // Quem gerencia regras só de um projeto também entra (feature 005).
  { href: "/regras", label: "Regras", icon: "scale", permission: "rules.manage", anyScope: true },
  // Quem envia documentos só de um projeto também entra (feature 006).
  {
    href: "/base-de-conhecimento",
    label: "Base de conhecimento",
    icon: "book",
    permission: "knowledge.upload",
    anyScope: true,
  },
  // Quem decide overrides (Tech Lead, Admin) ou mudanças de escopo (PO; Tech Lead se o tenant permitir), em
  // qualquer projeto (feature 012). O selo com a contagem vem do layout.
  {
    href: "/aprovacoes-pendentes",
    label: "Aprovações pendentes",
    icon: "inbox",
    permission: "overrides.approve",
    anyScope: true,
    orAnyScope: ["scope_changes.approve"],
  },
  // Quem lê a trilha de auditoria, no tenant ou só em projetos (feature 015): a tela mostra o que o escopo alcança.
  {
    href: "/auditoria",
    label: "Auditoria",
    icon: "history",
    permission: "audit.read",
    anyScope: true,
  },
  // Todos os papéis: cada pessoa vê e revoga os próprios tokens de CLI (feature 007).
  { href: "/meus-dispositivos", label: "Meus dispositivos", icon: "laptop", permission: null },
  // Todos os papéis: cada pessoa vincula a própria conta do Jira (feature 016).
  { href: "/minha-conta", label: "Minha conta", icon: "user", permission: null },
];

export function menuFor(permissions: readonly EffectivePermission[]): MenuItem[] {
  return MENU.filter(
    (item) =>
      item.permission === null ||
      (item.anyScope
        ? permissions.some((p) => p.permission === item.permission)
        : can(permissions, item.permission)) ||
      (item.orAnyScope ?? []).some((extra) => permissions.some((p) => p.permission === extra)),
  );
}

/** Rótulo do papel principal (o primeiro, na ordem da matriz) para o rodapé do menu. */
export function primaryRoleLabel(roleKeys: readonly RoleKey[]): string | null {
  const order = Object.keys(BASE_ROLES) as RoleKey[];
  const first = [...roleKeys].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
  return first ? BASE_ROLES[first].name : null;
}
