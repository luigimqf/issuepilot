// Entrada na pipeline e Definition of Ready (feature 010; specs/features/010-listagem-dor/spec.md).
// Puro: sem I/O e sem fornecedor. O worker lê a tarefa no issue tracker, pede a este módulo o que fazer e
// grava o resultado numa transação (ADR-0013). O estado só muda pela máquina de estados.
import type { IssueState } from "../integrations/status-mapping.js";
import {
  ISSUE_TYPE_LABELS,
  normalizeFieldLabel,
  type IssueType,
} from "../issue-templates/template.js";

/** Label do tracker que faz uma tarefa de projeto mapeado entrar na pipeline (Q1). */
export const OPT_IN_LABEL = "issue-pilot";

/** Nomes de tipo do tracker aceitos, já sem maiúsculas nem acentos (P3). */
const TYPE_BY_NAME: Readonly<Record<string, IssueType>> = {
  story: "feature",
  historia: "feature",
  feature: "feature",
  funcionalidade: "feature",
  bug: "bug",
  defeito: "bug",
  task: "chore",
  tarefa: "chore",
  chore: "chore",
  spike: "spike",
};

/** Tipo de tarefa para o nome do tipo no tracker; nulo quando o tipo não entra na pipeline. */
export function mapTrackerIssueType(name: string): IssueType | null {
  // Mesma comparação dos rótulos do template: sem as pontas, maiúsculas nem acentos.
  return TYPE_BY_NAME[normalizeFieldLabel(name)] ?? null;
}

export const DOR_RESULTS = ["passed", "missing_fields", "no_template"] as const;
export type DorResult = (typeof DOR_RESULTS)[number];

export interface Readiness {
  result: DorResult;
  /** Rótulos dos campos obrigatórios do template que faltam na descrição. */
  missingFields: string[];
}

/**
 * Definition of Ready (sem IA): a tarefa passa se o tipo tem template e todas as seções obrigatórias dele
 * estão preenchidas na descrição. Os critérios livres do perfil da empresa não são conferidos aqui (P2).
 */
export function evaluateReadiness(input: {
  hasTemplate: boolean;
  missingSections: readonly string[];
}): Readiness {
  if (!input.hasTemplate) return { result: "no_template", missingFields: [] };
  return input.missingSections.length === 0
    ? { result: "passed", missingFields: [] }
    : { result: "missing_fields", missingFields: [...input.missingSections] };
}

/** Textos dos comentários ao PO (spec 010 › Textos da interface); os mesmos de `packages/contracts`. */
export const INTAKE_COMMENTS = {
  dorMissing: (fields: readonly string[]) =>
    `Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: ${fields.join(", ")}.`,
  noTemplate: (typeLabel: string) =>
    `Não há template configurado para ${typeLabel}. Fale com o PO responsável pelos templates.`,
  unsupportedType: (typeName: string) =>
    `O tipo ${typeName} não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike.`,
} as const;

/** Comentário para o resultado da DoR; nulo quando a tarefa passou. */
export function intakeCommentText(readiness: Readiness, issueType: IssueType): string | null {
  if (readiness.result === "missing_fields") {
    return INTAKE_COMMENTS.dorMissing(readiness.missingFields);
  }
  if (readiness.result === "no_template") {
    return INTAKE_COMMENTS.noTemplate(ISSUE_TYPE_LABELS[issueType]);
  }
  return null;
}

/** O que a entrada precisa saber da tarefa que já está na pipeline. */
export interface IntakeCurrent {
  state: IssueState;
  /** Nulo em tarefa gravada antes da feature 010. */
  dorResult: DorResult | null;
  dorMissingFields: readonly string[];
}

export interface IntakeInput {
  /** Tarefa na pipeline; nula se ainda não entrou. */
  current: IntakeCurrent | null;
  /** A tarefa tem a label de opt-in no tracker agora. */
  hasOptInLabel: boolean;
  /** O tipo do tracker está na tabela de `mapTrackerIssueType`. */
  typeMapped: boolean;
  /**
   * Resultado da DoR para o tipo efetivo (o do tracker ou, se ele saiu da tabela, o gravado). Nulo quando
   * não há tipo para validar.
   */
  readiness: Readiness | null;
  /** A entrada foi disparada por uma edição no tracker (webhook), não por uma consulta (`list`, API). */
  edited: boolean;
  /** Já existe `issue.intake_skipped` para esta tarefa (o comentário de tipo não suportado já foi feito). */
  alreadySkipped: boolean;
}

export type IntakePlan =
  /** Fora da pipeline e sem a label: nada a fazer. */
  | { action: "ignore" }
  /** Com a label, mas de tipo fora da tabela: não entra; evento e comentário só na primeira vez. */
  | { action: "skip_unmapped"; firstTime: boolean }
  | { action: "import"; state: "ready" | "needs_info"; readiness: Readiness; comment: boolean }
  | {
      action: "update";
      /** Resultado a gravar; nulo = a DoR não é revalidada (estado depois de `ready`, ou sem tipo). */
      readiness: Readiness | null;
      transitionTo: "ready" | "needs_info" | null;
      /** Grava `issue.dor_validated` (o resultado, a lista de campos ou o estado mudou). */
      recordValidation: boolean;
      comment: boolean;
    };

const REVALIDATED: readonly IssueState[] = ["needs_info", "ready"];

const sameFields = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** Decide o que a entrada faz com uma tarefa lida do tracker. */
export function planIntake(input: IntakeInput): IntakePlan {
  const { current, readiness } = input;
  if (!current) {
    if (!input.hasOptInLabel) return { action: "ignore" };
    if (!input.typeMapped || !readiness) {
      return { action: "skip_unmapped", firstTime: !input.alreadySkipped };
    }
    const state = readiness.result === "passed" ? "ready" : "needs_info";
    return { action: "import", state, readiness, comment: state === "needs_info" };
  }

  // Remover a label não tira a tarefa da pipeline (P10); depois de `ready`, a edição não muda o estado.
  if (!readiness || !REVALIDATED.includes(current.state)) {
    return {
      action: "update",
      readiness: null,
      transitionTo: null,
      recordValidation: false,
      comment: false,
    };
  }

  const passed = readiness.result === "passed";
  const dorChanged =
    current.dorResult !== readiness.result ||
    !sameFields(current.dorMissingFields, readiness.missingFields);
  let transitionTo: "ready" | "needs_info" | null = null;
  if (current.state === "ready" && !passed) {
    transitionTo = "needs_info";
  } else if (current.state === "needs_info" && passed) {
    // Em `needs_info` com a DoR já passando, a tarefa espera outra coisa (mudança de escopo, feature 012):
    // só a edição no tracker a devolve, não uma consulta.
    if (current.dorResult !== "passed" || input.edited) transitionTo = "ready";
  }
  return {
    action: "update",
    readiness,
    transitionTo,
    recordValidation: dorChanged || transitionTo !== null,
    comment: !passed && (dorChanged || transitionTo === "needs_info"),
  };
}

/**
 * Responsável da tarefa depois de uma leitura do tracker (feature 016, P11). Desvincular, trocar de conta ou ser
 * desativado não tira a pessoa do lugar: sem usuário vinculado à conta, fica quem estava, desde que a conta no
 * tracker seja a mesma da última leitura. Conta diferente, ou nenhuma, quer dizer que o responsável mudou lá.
 */
export function resolveKeptAssignee(input: {
  /** Tarefa já na pipeline; nula se está entrando agora. */
  current: { assigneeUserId: string | null; externalAssigneeId: string | null } | null;
  /** Conta do responsável nesta leitura. */
  externalAssigneeId: string | null;
  /** Usuário vinculado a essa conta. */
  linkedUserId: string | null;
}): string | null {
  const { current, externalAssigneeId, linkedUserId } = input;
  if (externalAssigneeId === null) return null;
  if (linkedUserId !== null) return linkedUserId;
  return current?.externalAssigneeId === externalAssigneeId ? current.assigneeUserId : null;
}
