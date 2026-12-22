// Botões dos primeiros passos (feature 016), compartilhados pela tela e pelo teste.
import type { FirstStepId } from "@issue-pilot/contracts";

/** Tela que cada passo abre; nulo quando o passo é só no terminal. */
export const FIRST_STEP_LINKS: Record<FirstStepId, { href: string; label: string } | null> = {
  link_jira_account: { href: "/minha-conta", label: "Abrir Minha conta" },
  install_plugin: { href: "/meus-dispositivos", label: "Abrir Meus dispositivos" },
  check_repository: null,
  review_rules: { href: "/regras", label: "Abrir Regras" },
  review_issue_templates: { href: "/templates-de-tarefa", label: "Abrir Templates de tarefa" },
  review_pending_approvals: { href: "/aprovacoes-pendentes", label: "Abrir Aprovações pendentes" },
  review_audit: { href: "/auditoria", label: "Abrir Auditoria" },
};
