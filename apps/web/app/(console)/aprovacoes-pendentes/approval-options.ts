// O que a página (servidor) e a tela (cliente) de Aprovações pendentes compartilham (feature 012): as abas, o
// endereço e os textos aprovados com o mockup (design/telas/aprovacoes-pendentes.html). Sem "use client":
// valores exportados de um módulo de cliente chegam ao servidor como referência.
import type { EffectivePermission } from "@issue-pilot/domain";

export const APPROVALS_PATH = "/aprovacoes-pendentes";

export const APPROVAL_TABS = ["overrides", "escopo"] as const;
export type ApprovalTab = (typeof APPROVAL_TABS)[number];

const TAB_PERMISSION = {
  overrides: "overrides.approve",
  escopo: "scope_changes.approve",
} as const;

/** Abas que a pessoa vê: cada uma exige a permissão dela em algum escopo. */
export function approvalTabsFor(permissions: readonly EffectivePermission[]): ApprovalTab[] {
  return APPROVAL_TABS.filter((tab) =>
    permissions.some((p) => p.permission === TAB_PERMISSION[tab]),
  );
}

/** Aba da query (`?aba=escopo`); valor desconhecido ou aba sem permissão cai na primeira disponível. */
export function parseApprovalTab(
  searchParams: Record<string, string | string[] | undefined>,
  available: readonly ApprovalTab[],
): ApprovalTab | null {
  const raw = searchParams.aba;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return available.find((tab) => tab === value) ?? available[0] ?? null;
}

export const approvalsHref = (tab: ApprovalTab) =>
  tab === "overrides" ? APPROVALS_PATH : `${APPROVALS_PATH}?aba=${tab}`;

/** Complemento do item do menu para leitores de tela (o número aparece no selo). */
export const pendingApprovalsLabel = (count: number) => `${count} aguardando`;

export const APPROVAL_TEXTS = {
  title: "Aprovações pendentes",
  subtitle: "Pedidos que esperam a sua decisão. Cada decisão fica registrada na auditoria.",
  tabLabel: {
    overrides: (count: number) => `Overrides (${count})`,
    escopo: (count: number) => `Mudanças de escopo (${count})`,
  },
  tabHelp: {
    overrides:
      "Feedbacks recusados por conflito que um dev pediu para seguir mesmo assim. Quem pediu não pode decidir o próprio pedido.",
    escopo:
      "Feedbacks que alteram critérios de aceite. A tarefa fica parada até você decidir aqui ou ajustar a tarefa no Jira.",
  },
  empty: {
    overrides: {
      title: "Nenhum override aguardando aprovação.",
      help: "Os pedidos aparecem aqui quando um dev roda /issue-pilot:feedback --request-override.",
    },
    escopo: {
      title: "Nenhuma mudança de escopo aguardando decisão.",
      help: "Elas aparecem aqui quando um feedback altera um critério de aceite da tarefa.",
    },
  },
  listLabel: {
    overrides: "Overrides aguardando aprovação",
    escopo: "Mudanças de escopo aguardando decisão",
  },
  checkpoint: (number: number) => `Checkpoint ${number}`,
  blockerRule: "Regra bloqueante",
  document: "Documento",
  feedback: "Feedback",
  conflict: "Conflito",
  justification: "Justificativa",
  affectedCriteria: "Critérios afetados:",
  whatChanges: "O que muda",
  requestedBy: (name: string, date: string, time: string) =>
    `Pedido por ${name} em ${date} às ${time}.`,
  receivedAt: (date: string, time: string) => `Recebida em ${date} às ${time}.`,
  note: "Nota (opcional)",
  noteHelp: "A nota aparece para o dev no /issue-pilot:status.",
  cancel: "Cancelar",
  loadFailed: "Não foi possível carregar as aprovações pendentes. Recarregue a página.",
} as const;

/** Cada decisão da tela: rótulo do botão, título e explicação do diálogo e aviso de sucesso. */
export const APPROVAL_DECISIONS = {
  "override.approved": {
    action: "Aprovar",
    title: "Aprovar override?",
    explanation:
      "O feedback fica liberado, e o dev o aplica com /issue-pilot:feedback --apply. A decisão vira comentário na tarefa.",
    done: "Override aprovado.",
    destructive: false,
  },
  "override.denied": {
    action: "Negar",
    title: "Negar override?",
    explanation:
      "O feedback continua recusado. Se este feedback tiver outros pedidos pendentes, eles também são negados. A decisão vira comentário na tarefa.",
    done: "Override negado.",
    destructive: true,
  },
  "scope.approved": {
    action: "Aprovar mudança",
    title: "Aprovar mudança de escopo?",
    explanation: "A tarefa volta para a fila do dev, e a próxima spec aplica o feedback.",
    done: "Mudança de escopo aprovada.",
    destructive: false,
  },
  "scope.rejected": {
    action: "Manter escopo",
    title: "Manter o escopo?",
    explanation: "A tarefa volta para a fila do dev, e o feedback não é aplicado.",
    done: "Escopo mantido.",
    destructive: false,
  },
} as const;
export type ApprovalDecision = keyof typeof APPROVAL_DECISIONS;
