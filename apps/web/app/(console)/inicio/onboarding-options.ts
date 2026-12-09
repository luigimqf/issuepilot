// Textos e etapas do assistente de onboarding usados pela página (servidor) e pelo assistente (cliente).
// Sem "use client": constantes exportadas de um módulo de cliente chegam ao servidor como referência.
import type { OnboardingWizardStep } from "@issue-pilot/domain";

export const ONBOARDING_TEXTS = {
  title: "Configuração inicial",
  intro:
    "Siga as etapas para deixar a empresa pronta para a pipeline. Você pode pular uma etapa e resolver depois.",
  steps: "Etapas",
  completed: "Concluída: ",
  skip: "Pular etapa",
  next: "Continuar",
  finish: "Concluir",
  saveError: "Não foi possível salvar a etapa. Tente de novo.",
  done: "Configuração inicial concluída. Acompanhe o que falta em Saúde da configuração.",
} as const;

export const stepCount = (position: number, total: number) => `Etapa ${position} de ${total}`;

export interface OnboardingStepContent {
  description: string;
  /** Atalhos para as telas onde a etapa é feita. */
  links: ReadonlyArray<{ href: string; label: string }>;
}

export const ONBOARDING_STEP_CONTENT: Readonly<
  Record<OnboardingWizardStep, OnboardingStepContent>
> = {
  company: {
    description:
      "Descreva a empresa, o glossário do negócio e a Definition of Ready. Isso entra em toda spec.",
    links: [{ href: "/perfil-da-empresa", label: "Abrir Perfil da empresa" }],
  },
  integrations: {
    description: "Conecte o Jira e o GitHub para a pipeline ler as tarefas e abrir os PRs.",
    links: [{ href: "/integracoes", label: "Abrir Integrações" }],
  },
  users: {
    description: "Convide as pessoas da equipe e dê um papel a cada uma.",
    links: [{ href: "/usuarios", label: "Abrir Usuários e papéis" }],
  },
  rules_and_documents: {
    description:
      "Cadastre as regras da empresa e envie os documentos que a pipeline deve consultar.",
    links: [
      { href: "/regras", label: "Abrir Regras" },
      { href: "/base-de-conhecimento", label: "Abrir Base de conhecimento" },
    ],
  },
  first_project: {
    description: "Crie o primeiro projeto e vincule o repositório dele.",
    links: [{ href: "/projetos", label: "Abrir Projetos" }],
  },
};
