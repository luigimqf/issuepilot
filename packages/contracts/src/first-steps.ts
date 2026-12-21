import { z } from "zod";

// Primeiros passos do usuário (feature 016, RF-030), espelhando contracts/openapi.yaml. Quem decide os passos é
// o domínio (`firstStepsFor`); os ids existem nos dois lados e um teste da API confere.

export const FIRST_STEP_IDS = [
  "link_jira_account",
  "install_plugin",
  "check_repository",
  "review_rules",
  "review_issue_templates",
  "review_pending_approvals",
  // Feature 015: quem tem `audit.read`.
  "review_audit",
] as const;
export const firstStepIdSchema = z.enum(FIRST_STEP_IDS);
export type FirstStepId = z.infer<typeof firstStepIdSchema>;

export const firstStepSchema = z.object({
  id: firstStepIdSchema,
  done: z.boolean(),
  /** A pessoa marca como feito; os outros saem do estado do usuário. */
  informative: z.boolean(),
});
export type FirstStep = z.infer<typeof firstStepSchema>;

export const firstStepsSchema = z.object({
  visible: z.boolean(),
  steps: z.array(firstStepSchema),
});
export type FirstSteps = z.infer<typeof firstStepsSchema>;

/** Rótulos da tabela "Passos e de onde vem cada um" da spec 016. */
export const FIRST_STEP_LABELS: Record<FirstStepId, string> = {
  link_jira_account: "Vincular a conta do Jira",
  install_plugin: "Instalar o plugin e fazer login no CLI",
  check_repository: "Conferir o repositório com /issue-pilot:doc",
  review_rules: "Conhecer as regras do projeto",
  review_issue_templates: "Conferir os templates de tarefa",
  review_pending_approvals: "Conhecer Aprovações pendentes",
  review_audit: "Conhecer a Auditoria",
};

export const FIRST_STEPS_MESSAGES = {
  title: "Primeiros passos",
  dismiss: "Dispensar",
  done: "Feito",
  pending: "Pendente",
  acknowledge: "Marcar como feito",
  acknowledgeFailed: "Não foi possível marcar o passo como feito. Tente de novo.",
  dismissFailed: "Não foi possível dispensar os primeiros passos. Tente de novo.",
  descriptions: {
    link_jira_account: "Para as suas tarefas aparecerem no /issue-pilot:list.",
    install_plugin: "Instale o plugin issue-pilot no Claude Code e rode /issue-pilot:login.",
    check_repository:
      "Rode o comando na pasta do repositório. Ele mostra o que falta configurar.",
    review_rules: "São elas que a IA precisa seguir em cada entrega.",
    review_issue_templates: "Eles dizem quais campos cada tipo de tarefa precisa ter.",
    review_pending_approvals: "É onde aparecem os pedidos que esperam a sua decisão.",
    review_audit: "É onde fica o histórico de cada entrega: quem fez o quê e quando.",
  } satisfies Record<FirstStepId, string>,
  allDone: "Tudo pronto. Você já pode usar o Issue-Pilot.",
} as const;
